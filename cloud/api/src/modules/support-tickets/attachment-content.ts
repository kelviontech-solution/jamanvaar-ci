import { BadRequestException } from '@nestjs/common';
import { MAX_ATTACHMENT_BYTES, type AttachmentDto } from './dto/ticket.dto';

const suffixes: Record<string, string[]> = {
  'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/webp': ['webp'],
  'image/gif': ['gif'], 'application/pdf': ['pdf'], 'text/plain': ['txt', 'log']
};

function matches(data: Buffer, type: string): boolean {
  const header = data.toString('latin1', 0, 16);
  switch (type) {
    case 'image/png': return header.startsWith('\x89PNG\r\n\x1a\n') && header.endsWith('IHDR') && data.length >= 33;
    case 'image/jpeg': return header.startsWith('\xff\xd8\xff') && data.length >= 12;
    case 'image/webp': return header.startsWith('RIFF') && /^WEBPVP8[ LX]/.test(header.slice(8)) && data.length >= 20;
    case 'image/gif': return /^GIF8[79]a/.test(header) && data.length >= 13;
    case 'application/pdf': return /^%PDF-[12]\.\d/.test(header);
    case 'text/plain':
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
        return !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text);
      } catch { return false; }
    default: return false;
  }
}

export function decodeAttachment({ fileName, mimeType, dataBase64 }: AttachmentDto): Buffer {
  const limit = 4 * Math.ceil(MAX_ATTACHMENT_BYTES / 3);
  if (dataBase64.length > limit) throw new BadRequestException('Files can be at most 2 MB.');
  if (!dataBase64) throw new BadRequestException('The file is empty.');
  if (/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069/\\]/.test(fileName) ||
      !suffixes[mimeType]?.includes(fileName.split('.').pop()?.toLowerCase() ?? '') || !fileName.includes('.')) {
    throw new BadRequestException('Choose a file with a matching file extension.');
  }
  const data = Buffer.from(dataBase64, 'base64');
  if (data.length > MAX_ATTACHMENT_BYTES) throw new BadRequestException('Files can be at most 2 MB.');
  if (!data.length || data.toString('base64') !== dataBase64 || !matches(data, mimeType)) {
    throw new BadRequestException('File content does not match the selected format.');
  }
  return data;
}
