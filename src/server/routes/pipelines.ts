import { Router } from 'express';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { opportunities, pipelines, pipelineStages } from '../../db/schema.ts';
import {
  requireAuth,
  requireOrgContext,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {
  pipelinePatchSchema,
  pipelineWriteSchema,
  stagePatchSchema,
  stageWriteSchema,
  uuidSchema,
} from '../../contracts/index.ts';
import { sendError } from '../errors.ts';

const router = Router();
router.use(requireAuth, requireOrgContext);

router.get('/pipelines', requirePermission('opportunities.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const pipeRows = await db
      .select()
      .from(pipelines)
      .where(eq(pipelines.organizationId, ctx.organizationId))
      .orderBy(asc(pipelines.createdAt));

    const stageRows = await db
      .select()
      .from(pipelineStages)
      .where(eq(pipelineStages.organizationId, ctx.organizationId))
      .orderBy(asc(pipelineStages.position));

    const stagesByPipeline = new Map<string, typeof stageRows>();
    for (const s of stageRows) {
      const arr = stagesByPipeline.get(s.pipelineId) ?? [];
      arr.push(s);
      stagesByPipeline.set(s.pipelineId, arr);
    }

    res.json({
      data: pipeRows.map((p) => ({
        ...p,
        stages: stagesByPipeline.get(p.id) ?? [],
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/pipelines', requirePermission('pipelines.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const body = pipelineWriteSchema.parse(req.body);

    const created = await db.transaction(async (tx) => {
      if (body.is_default) {
        await tx
          .update(pipelines)
          .set({ isDefault: false })
          .where(and(eq(pipelines.organizationId, ctx.organizationId), eq(pipelines.operationType, body.operation_type)));
      }
      const [pipe] = await tx
        .insert(pipelines)
        .values({
          organizationId: ctx.organizationId,
          name: body.name,
          operationType: body.operation_type,
          isDefault: Boolean(body.is_default),
        })
        .returning();

      const defaultStages = [
        { name: 'Triagem', position: 0, stageType: 'open', color: '#64748B' },
        { name: 'Proposta', position: 1, stageType: 'open', color: '#2563EB' },
        { name: 'Ganho', position: 2, stageType: 'won', color: '#16A34A' },
        { name: 'Perdido', position: 3, stageType: 'lost', color: '#DC2626' },
      ];
      const stages = await tx
        .insert(pipelineStages)
        .values(
          defaultStages.map((s) => ({
            organizationId: ctx.organizationId,
            pipelineId: pipe.id,
            name: s.name,
            position: s.position,
            stageType: s.stageType,
            color: s.color,
          }))
        )
        .returning();

      return { ...pipe, stages };
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/pipelines/:id', requirePermission('pipelines.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = pipelinePatchSchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      if (body.is_default) {
        const [current] = await tx
          .select()
          .from(pipelines)
          .where(and(eq(pipelines.id, id), eq(pipelines.organizationId, ctx.organizationId)));
        if (!current) return null;
        await tx
          .update(pipelines)
          .set({ isDefault: false })
          .where(
            and(
              eq(pipelines.organizationId, ctx.organizationId),
              eq(pipelines.operationType, body.operation_type ?? current.operationType)
            )
          );
      }

      const [row] = await tx
        .update(pipelines)
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.operation_type !== undefined ? { operationType: body.operation_type } : {}),
          ...(body.is_default !== undefined ? { isDefault: body.is_default } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(pipelines.id, id), eq(pipelines.organizationId, ctx.organizationId)))
        .returning();
      return row ?? null;
    });

    if (!updated) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Funil não encontrado.');
      return;
    }
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/pipelines/:id', requirePermission('pipelines.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [oppCount] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(opportunities)
      .where(and(eq(opportunities.organizationId, ctx.organizationId), eq(opportunities.pipelineId, id), isNull(opportunities.deletedAt)));

    if ((oppCount?.total ?? 0) > 0) {
      sendError(req, res, 409, 'RESOURCE_CONFLICT', 'Não é possível excluir um funil com oportunidades vinculadas.');
      return;
    }

    const [deleted] = await db
      .delete(pipelines)
      .where(and(eq(pipelines.id, id), eq(pipelines.organizationId, ctx.organizationId)))
      .returning();
    if (!deleted) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Funil não encontrado.');
      return;
    }
    res.json({ data: { id, deleted: true } });
  } catch (err) {
    next(err);
  }
});

router.post('/pipelines/:id/stages', requirePermission('pipelines.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const pipelineId = String(req.params.id);
    const body = stageWriteSchema.parse(req.body);

    const [pipeline] = await db
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(and(eq(pipelines.id, pipelineId), eq(pipelines.organizationId, ctx.organizationId)));

    if (!pipeline) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Funil não encontrado.');
      return;
    }

    const [created] = await db
      .insert(pipelineStages)
      .values({
        organizationId: ctx.organizationId,
        pipelineId,
        name: body.name,
        position: body.position,
        stageType: body.stage_type,
        isActive: body.is_active ?? true,
        color: body.color ?? null,
      })
      .returning();

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/pipelines/:id/stages/:stageId', requirePermission('pipelines.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const body = stagePatchSchema.parse(req.body);
    const [updated] = await db
      .update(pipelineStages)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.position !== undefined ? { position: body.position } : {}),
        ...(body.stage_type !== undefined ? { stageType: body.stage_type } : {}),
        ...(body.is_active !== undefined ? { isActive: body.is_active } : {}),
        ...(body.color !== undefined ? { color: body.color } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(pipelineStages.id, String(req.params.stageId)),
          eq(pipelineStages.pipelineId, String(req.params.id)),
          eq(pipelineStages.organizationId, req.ctx!.organizationId)
        )
      )
      .returning();
    if (!updated) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Etapa não encontrada.');
      return;
    }
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/pipelines/:id/stages/:stageId', requirePermission('pipelines.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const stageId = String(req.params.stageId);
    const [oppCount] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(opportunities)
      .where(and(eq(opportunities.organizationId, ctx.organizationId), eq(opportunities.stageId, stageId), isNull(opportunities.deletedAt)));
    if ((oppCount?.total ?? 0) > 0) {
      sendError(req, res, 409, 'RESOURCE_CONFLICT', 'Não é possível excluir uma etapa que contém oportunidades.');
      return;
    }

    const [deleted] = await db
      .delete(pipelineStages)
      .where(
        and(
          eq(pipelineStages.id, stageId),
          eq(pipelineStages.pipelineId, String(req.params.id)),
          eq(pipelineStages.organizationId, ctx.organizationId)
        )
      )
      .returning();
    if (!deleted) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Etapa não encontrada.');
      return;
    }
    res.json({ data: { id: stageId, deleted: true } });
  } catch (err) {
    next(err);
  }
});

router.post('/pipelines/:id/stages/reorder', requirePermission('pipelines.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const pipelineId = String(req.params.id);
    const body = z.object({ stage_ids: z.array(uuidSchema).min(1) }).strict().parse(req.body);

    const reordered = await db.transaction(async (tx) => {
      const existingStages = await tx
        .select()
        .from(pipelineStages)
        .where(and(eq(pipelineStages.pipelineId, pipelineId), eq(pipelineStages.organizationId, ctx.organizationId)));

      // Offset positions temporarily to respect unique(pipeline_id, position)
      for (let i = 0; i < existingStages.length; i++) {
        await tx
          .update(pipelineStages)
          .set({ position: 10000 + i })
          .where(eq(pipelineStages.id, existingStages[i].id));
      }

      for (let idx = 0; idx < body.stage_ids.length; idx++) {
        await tx
          .update(pipelineStages)
          .set({ position: idx, updatedAt: new Date() })
          .where(
            and(
              eq(pipelineStages.id, body.stage_ids[idx]),
              eq(pipelineStages.pipelineId, pipelineId),
              eq(pipelineStages.organizationId, ctx.organizationId)
            )
          );
      }

      return tx
        .select()
        .from(pipelineStages)
        .where(and(eq(pipelineStages.pipelineId, pipelineId), eq(pipelineStages.organizationId, ctx.organizationId)))
        .orderBy(asc(pipelineStages.position));
    });

    res.json({ data: reordered });
  } catch (err) {
    next(err);
  }
});

export default router;
