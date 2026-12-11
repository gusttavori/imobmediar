import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeBase64FilePayload,
  FileValidationError,
  getSafeDownloadHeaders,
  validateUploadedFile,
} from './file-security.ts';

// Minimal valid 1x1 transparent PNG
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

// Minimal valid JPEG (SOI + APP0 + SOF0 1x1 + DHT/SOS + EOI)
const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
  0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xda, 0x00,
  0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0xff, 0xd9,
]);

// Minimal valid WEBP header
const VALID_WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x18, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP'),
  Buffer.from('VP8 '),
  Buffer.from([0x0c, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
]);

const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'ascii');

test('accepts valid PNG, JPEG, WEBP, PDF, CSV, and TXT files matching extension and magic bytes', () => {
  assert.equal(
    validateUploadedFile({ originalName: 'foto.png', mimeType: 'image/png', buffer: VALID_PNG }).mimeType,
    'image/png'
  );
  assert.equal(
    validateUploadedFile({ originalName: 'fachada.jpg', mimeType: 'image/jpeg', buffer: VALID_JPEG }).mimeType,
    'image/jpeg'
  );
  assert.equal(
    validateUploadedFile({ originalName: 'planta.webp', mimeType: 'image/webp', buffer: VALID_WEBP }).mimeType,
    'image/webp'
  );
  assert.equal(
    validateUploadedFile({ originalName: 'autorizacao.pdf', mimeType: 'application/pdf', buffer: VALID_PDF }).mimeType,
    'application/pdf'
  );
  assert.equal(
    validateUploadedFile({
      originalName: 'leads.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('titulo,email\nLead 1,lead1@example.com\n', 'utf8'),
    }).mimeType,
    'text/csv'
  );
  assert.equal(
    validateUploadedFile({
      originalName: 'observacoes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Anotação de visita segura.', 'utf8'),
    }).mimeType,
    'text/plain'
  );
});

test('blocks MIME spoofing, mismatched magic bytes, and double/dangerous extensions', () => {
  assert.throws(
    () =>
      validateUploadedFile({
        originalName: 'foto.jpg',
        mimeType: 'image/jpeg',
        buffer: Buffer.from('<html><script>alert(1)</script></html>', 'utf8'),
      }),
    FileValidationError
  );

  assert.throws(
    () =>
      validateUploadedFile({
        originalName: 'falso.png',
        mimeType: 'image/png',
        buffer: VALID_JPEG,
      }),
    FileValidationError
  );

  assert.throws(
    () =>
      validateUploadedFile({
        originalName: 'payload.html.jpg',
        mimeType: 'image/jpeg',
        buffer: VALID_JPEG,
      }),
    FileValidationError
  );

  assert.throws(
    () =>
      validateUploadedFile({
        originalName: 'arquivo-sem-extensao',
        mimeType: 'text/plain',
        buffer: Buffer.from('texto', 'utf8'),
      }),
    FileValidationError
  );

  assert.throws(
    () =>
      validateUploadedFile({
        originalName: 'vetor.svg',
        mimeType: 'image/svg+xml',
        buffer: Buffer.from('<svg></svg>', 'utf8'),
      }),
    FileValidationError
  );
});

test('blocks executables (MZ/ELF/PK/shebang), HTML/JS payloads in TXT/CSV, and active JS inside PDF', () => {
  assert.throws(
    () =>
      validateUploadedFile({
        originalName: 'programa.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'latin1'),
      }),
    FileValidationError
  );

  assert.throws(
    () =>
      validateUploadedFile({
        originalName: 'elf.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]),
      }),
    FileValidationError
  );

  assert.throws(
    () =>
      validateUploadedFile({
        originalName: 'xss.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('<!doctype html><script>fetch("https://evil.test")</script>', 'utf8'),
      }),
    FileValidationError
  );

  assert.throws(
    () =>
      validateUploadedFile({
        originalName: 'leads.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('nome,nota\nAna,<img src=x onerror=alert(1)>\n', 'utf8'),
      }),
    FileValidationError
  );

  assert.throws(
    () =>
      validateUploadedFile({
        originalName: 'contrato-ativo.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.7\n1 0 obj\n<< /S /JavaScript /JS (app.alert(1)) >>\nendobj\n%%EOF', 'ascii'),
      }),
    FileValidationError
  );
});

test('rejects oversized buffers and malformed/mismatched base64 Data URIs', () => {
  assert.throws(
    () =>
      validateUploadedFile({
        originalName: 'grande.txt',
        mimeType: 'text/plain',
        buffer: Buffer.alloc(10 * 1024 * 1024 + 1, 0x41),
      }),
    FileValidationError
  );

  assert.throws(
    () => decodeBase64FilePayload('data:text/html;base64,PGh0bWw+', 'image/png'),
    FileValidationError
  );

  assert.throws(() => decodeBase64FilePayload('@@@not-base64@@@', 'text/plain'), FileValidationError);
});

test('builds safe Content-Disposition headers (attachment for PDF/CSV/TXT, inline only for safe raster images)', () => {
  const pdfHeaders = getSafeDownloadHeaders({ mimeType: 'application/pdf', originalName: 'contrato.pdf' });
  assert.match(pdfHeaders['Content-Disposition'], /^attachment;/);
  assert.equal(pdfHeaders['X-Content-Type-Options'], 'nosniff');
  assert.equal(pdfHeaders['Content-Security-Policy'], "default-src 'none'; sandbox");

  const csvHeaders = getSafeDownloadHeaders({ mimeType: 'text/csv', originalName: 'leads.csv' });
  assert.match(csvHeaders['Content-Disposition'], /^attachment;/);

  const txtHeaders = getSafeDownloadHeaders({ mimeType: 'text/plain', originalName: 'nota.txt' });
  assert.match(txtHeaders['Content-Disposition'], /^attachment;/);

  const imgInlineHeaders = getSafeDownloadHeaders({ mimeType: 'image/png', originalName: 'foto.png' });
  assert.match(imgInlineHeaders['Content-Disposition'], /^inline;/);

  const imgAttachmentHeaders = getSafeDownloadHeaders({
    mimeType: 'image/png',
    originalName: 'foto.png',
    forceDownload: true,
  });
  assert.match(imgAttachmentHeaders['Content-Disposition'], /^attachment;/);
});
