export const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_CSV_IMPORT_BYTES = 2 * 1024 * 1024; // 2 MB

export const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'text/csv',
  'text/plain',
]);

const MIME_TO_EXTENSIONS: Record<string, readonly string[]> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'application/pdf': ['.pdf'],
  'text/csv': ['.csv'],
  'text/plain': ['.txt'],
};

const DANGEROUS_EXTENSION_SEGMENTS = new Set([
  'exe',
  'dll',
  'msi',
  'bat',
  'cmd',
  'sh',
  'bash',
  'ps1',
  'vbs',
  'js',
  'mjs',
  'cjs',
  'ts',
  'jsx',
  'tsx',
  'html',
  'htm',
  'xhtml',
  'svg',
  'xml',
  'php',
  'phtml',
  'jsp',
  'asp',
  'aspx',
  'py',
  'rb',
  'pl',
  'jar',
  'com',
  'scr',
]);

const ACTIVE_TEXT_PAYLOAD_PATTERNS: RegExp[] = [
  /<script\b/i,
  /<\/script\b/i,
  /<!doctype\s+html/i,
  /<html[\s>]/i,
  /<head[\s>]/i,
  /<body[\s>]/i,
  /<svg[\s>]/i,
  /<iframe[\s>]/i,
  /<object[\s>]/i,
  /<embed[\s>]/i,
  /<\?php/i,
  /javascript\s*:/i,
  /\bon(?:error|load|click|mouseover|focus|submit)\s*=/i,
];

const DANGEROUS_PDF_PATTERNS: RegExp[] = [
  /\/JavaScript\b/i,
  /\/JS(?:\s|\(|\[|\/)/,
  /\/Launch\b/i,
  /\/RichMedia\b/i,
];

export class FileValidationError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 422, code = 'VALIDATION_ERROR') {
    super(message);
    this.name = 'FileValidationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function sanitizeOriginalFilename(originalName: string): string {
  const baseName = originalName.trim().split(/[/\\]/).pop() ?? '';
  const cleaned = baseName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 120);
  if (!cleaned) {
    throw new FileValidationError('Nome de arquivo inválido.');
  }
  return cleaned;
}

export function validateFilenameForMime(originalName: string, mimeType: string): string {
  const safeName = sanitizeOriginalFilename(originalName);
  const parts = safeName.toLowerCase().split('.');
  if (parts.length < 2) {
    throw new FileValidationError('O arquivo deve possuir uma extensão válida compatível com o tipo MIME.');
  }

  for (let i = 1; i < parts.length; i += 1) {
    if (DANGEROUS_EXTENSION_SEGMENTS.has(parts[i])) {
      throw new FileValidationError('Extensão de arquivo bloqueada por política de segurança.');
    }
  }

  const ext = `.${parts[parts.length - 1]}`;
  const allowedExts = MIME_TO_EXTENSIONS[mimeType];
  if (!allowedExts || !allowedExts.includes(ext)) {
    throw new FileValidationError('A extensão do arquivo não corresponde ao tipo MIME declarado.');
  }

  return safeName;
}

export function decodeBase64FilePayload(rawInput: string, declaredMimeType: string): Buffer {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new FileValidationError('Conteúdo base64 vazio.');
  }

  let base64Body = trimmed;
  if (trimmed.startsWith('data:')) {
    const commaIdx = trimmed.indexOf(',');
    if (commaIdx === -1) {
      throw new FileValidationError('Data URI inválido.');
    }
    const header = trimmed.slice(5, commaIdx).toLowerCase();
    const mimePart = header.split(';')[0];
    if (!header.includes(';base64') || mimePart !== declaredMimeType.toLowerCase()) {
      throw new FileValidationError('Cabeçalho Data URI incompatível com o tipo MIME declarado.');
    }
    base64Body = trimmed.slice(commaIdx + 1);
  }

  const compact = base64Body.replace(/\s+/g, '');
  if (!compact || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    throw new FileValidationError('Conteúdo base64 malformado.');
  }

  const buffer = Buffer.from(compact, 'base64');
  if (buffer.byteLength === 0) {
    throw new FileValidationError('Arquivo vazio não é permitido.');
  }
  return buffer;
}

function hasExecutableOrArchiveMagic(buffer: Buffer): boolean {
  if (buffer.byteLength >= 2) {
    // Windows PE / DOS MZ
    if (buffer[0] === 0x4d && buffer[1] === 0x5a) return true;
    // Shebang #!
    if (buffer[0] === 0x23 && buffer[1] === 0x21) return true;
  }
  if (buffer.byteLength >= 4) {
    // ELF binary
    if (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) return true;
    // ZIP / JAR / APK / OOXML
    if (buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05) && (buffer[3] === 0x04 || buffer[3] === 0x06)) {
      return true;
    }
    // Mach-O
    const magicBE = buffer.readUInt32BE(0);
    if (magicBE === 0xfeedface || magicBE === 0xfeedfacf || magicBE === 0xcefaedfe || magicBE === 0xcffaedfe || magicBE === 0xcafebabe) {
      return true;
    }
  }
  return false;
}

function validatePngBinary(buffer: Buffer): void {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buffer.byteLength < 33) {
    throw new FileValidationError('Imagem PNG inválida ou truncada.');
  }
  for (let i = 0; i < sig.length; i += 1) {
    if (buffer[i] !== sig[i]) {
      throw new FileValidationError('Assinatura binária incompatível com PNG.');
    }
  }
  const ihdrLen = buffer.readUInt32BE(8);
  const ihdrType = buffer.subarray(12, 16).toString('ascii');
  if (ihdrType !== 'IHDR' || ihdrLen !== 13) {
    throw new FileValidationError('Cabeçalho IHDR de PNG inválido.');
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width === 0 || height === 0 || width > 30000 || height > 30000) {
    throw new FileValidationError('Dimensões da imagem PNG são inválidas.');
  }
  const iendSig = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  if (!buffer.includes(iendSig)) {
    throw new FileValidationError('Estrutura PNG incompleta (marcador IEND ausente).');
  }
}

function validateJpegBinary(buffer: Buffer): void {
  if (buffer.byteLength < 12 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
    throw new FileValidationError('Assinatura binária incompatível com JPEG.');
  }

  let offset = 2;
  let hasStartOfFrame = false;
  let hasStartOfScan = false;

  while (offset + 1 < buffer.byteLength) {
    if (buffer[offset] !== 0xff) {
      throw new FileValidationError('Estrutura JPEG corrompida ou inválida.');
    }
    while (offset < buffer.byteLength && buffer[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buffer.byteLength) break;

    const marker = buffer[offset];
    offset += 1;

    if (marker === 0xd9) {
      // EOI
      if (hasStartOfFrame && hasStartOfScan) {
        return;
      }
      throw new FileValidationError('JPEG inválido sem dados completos de imagem.');
    }

    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }

    if (offset + 2 > buffer.byteLength) {
      throw new FileValidationError('Segmento JPEG truncado.');
    }
    const segLen = buffer.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buffer.byteLength) {
      throw new FileValidationError('Comprimento de segmento JPEG inválido.');
    }

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (segLen < 7) {
        throw new FileValidationError('Frame JPEG inválido.');
      }
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      if (width === 0 || height === 0 || width > 30000 || height > 30000) {
        throw new FileValidationError('Dimensões da imagem JPEG são inválidas.');
      }
      hasStartOfFrame = true;
    }

    if (marker === 0xda) {
      hasStartOfScan = true;
      // Entropy-coded scan data follows until EOI (0xFFD9)
      const eoiIdx = buffer.lastIndexOf(Buffer.from([0xff, 0xd9]));
      if (eoiIdx === -1 || eoiIdx < offset + segLen || !hasStartOfFrame) {
        throw new FileValidationError('JPEG inválido ou truncado.');
      }
      return;
    }

    offset += segLen;
  }

  throw new FileValidationError('Imagem JPEG incompleta ou inválida.');
}

function validateWebpBinary(buffer: Buffer): void {
  if (buffer.byteLength < 20) {
    throw new FileValidationError('Imagem WEBP inválida ou truncada.');
  }
  const riff = buffer.subarray(0, 4).toString('ascii');
  const webp = buffer.subarray(8, 12).toString('ascii');
  const chunk = buffer.subarray(12, 16).toString('ascii');
  if (riff !== 'RIFF' || webp !== 'WEBP') {
    throw new FileValidationError('Assinatura binária incompatível com WEBP.');
  }
  if (chunk !== 'VP8 ' && chunk !== 'VP8L' && chunk !== 'VP8X') {
    throw new FileValidationError('Cabeçalho de imagem WEBP inválido.');
  }
}

function validatePdfBinary(buffer: Buffer): void {
  if (buffer.byteLength < 16) {
    throw new FileValidationError('Arquivo PDF inválido ou truncado.');
  }
  const header = buffer.subarray(0, 8).toString('ascii');
  if (!/^%PDF-[12]\.\d/.test(header)) {
    throw new FileValidationError('Assinatura binária incompatível com PDF.');
  }
  const tail = buffer.subarray(Math.max(0, buffer.byteLength - 2048)).toString('latin1');
  if (!tail.includes('%%EOF')) {
    throw new FileValidationError('Arquivo PDF corrompido (marcador %%EOF ausente).');
  }
  const fullLatin1 = buffer.toString('latin1');
  for (const pattern of DANGEROUS_PDF_PATTERNS) {
    if (pattern.test(fullLatin1)) {
      throw new FileValidationError('PDF contém instruções ativas bloqueadas por política de segurança.');
    }
  }
}

function validateTextOrCsvContent(buffer: Buffer, mimeType: 'text/csv' | 'text/plain'): void {
  if (buffer.includes(0x00)) {
    throw new FileValidationError('Conteúdo binário não é permitido em arquivos de texto ou CSV.');
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new FileValidationError('Arquivo de texto/CSV deve usar codificação UTF-8 válida.');
  }

  for (const pattern of ACTIVE_TEXT_PAYLOAD_PATTERNS) {
    if (pattern.test(text)) {
      throw new FileValidationError('Conteúdo HTML, SVG ou script malicioso bloqueado.');
    }
  }

  if (mimeType === 'text/csv') {
    const nonEmptyLines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (nonEmptyLines.length === 0) {
      throw new FileValidationError('O arquivo CSV não contém linhas válidas.');
    }
  }
}

export function validateUploadedFile(params: {
  originalName: string;
  mimeType: string;
  buffer: Buffer;
  maxBytes?: number;
}): { safeName: string; mimeType: string; size: number } {
  const mimeType = params.mimeType.trim().toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new FileValidationError('Tipo MIME não permitido.');
  }

  const maxBytes = params.maxBytes ?? MAX_FILE_BYTES;
  if (params.buffer.byteLength === 0 || params.buffer.byteLength > maxBytes) {
    throw new FileValidationError(`Arquivo vazio ou acima do limite de ${Math.round(maxBytes / (1024 * 1024))} MB.`);
  }

  const safeName = validateFilenameForMime(params.originalName, mimeType);

  if (hasExecutableOrArchiveMagic(params.buffer)) {
    throw new FileValidationError('Assinatura de executável ou arquivo compactado bloqueada.');
  }

  switch (mimeType) {
    case 'image/png':
      validatePngBinary(params.buffer);
      break;
    case 'image/jpeg':
      validateJpegBinary(params.buffer);
      break;
    case 'image/webp':
      validateWebpBinary(params.buffer);
      break;
    case 'application/pdf':
      validatePdfBinary(params.buffer);
      break;
    case 'text/csv':
    case 'text/plain':
      validateTextOrCsvContent(params.buffer, mimeType);
      break;
    default:
      throw new FileValidationError('Tipo de arquivo não suportado.');
  }

  return {
    safeName,
    mimeType,
    size: params.buffer.byteLength,
  };
}

export function getSafeDownloadHeaders(params: {
  mimeType: string;
  originalName: string;
  forceDownload?: boolean;
}): Record<string, string> {
  const mimeType = params.mimeType.toLowerCase();
  const safeName = params.originalName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'arquivo';
  const isSafeInlineImage =
    !params.forceDownload && (mimeType === 'image/jpeg' || mimeType === 'image/png' || mimeType === 'image/webp');
  const dispositionType = isSafeInlineImage ? 'inline' : 'attachment';
  const encodedName = encodeURIComponent(safeName);

  const contentType =
    mimeType === 'text/plain' || mimeType === 'text/csv' ? `${mimeType}; charset=utf-8` : mimeType;

  return {
    'Content-Type': contentType,
    'Content-Disposition': `${dispositionType}; filename="${safeName}"; filename*=UTF-8''${encodedName}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
}
