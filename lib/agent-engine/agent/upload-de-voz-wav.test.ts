import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createAdminClientMock, uploadMock } = vi.hoisted(() => ({
  createAdminClientMock: vi.fn(),
  uploadMock: vi.fn(),
}));

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: createAdminClientMock,
}));

import { uploadDeVoz } from './inbound-turn';

describe('uploadDeVoz — extensão acompanha o mimeType (wav, ogg, mp3)', () => {
  beforeEach(() => {
    uploadMock.mockReset();
    uploadMock.mockResolvedValue({ error: null });
    createAdminClientMock.mockReturnValue({ storage: { from: () => ({ upload: uploadMock }) } });
  });

  it('usa .wav quando mimeType é audio/wav (não grava RIFF WAV em .mp3)', async () => {
    const path = await uploadDeVoz({
      tenantId: 'org-1',
      conversationId: 'conv-1',
      jobId: 'job-1',
      seq: 1,
      audio: Buffer.from('RIFF....WAVE'),
      mimeType: 'audio/wav',
    });

    expect(path).toBe('org-1/conv-1/voz-agente-job-1-1.wav');
    expect(uploadMock).toHaveBeenCalledWith('org-1/conv-1/voz-agente-job-1-1.wav', expect.any(Buffer), {
      contentType: 'audio/wav',
      upsert: true,
    });
  });

  it('usa .wav também para audio/x-wav e audio/wav com parâmetros', async () => {
    const p1 = await uploadDeVoz({
      tenantId: 'org-1',
      conversationId: 'conv-1',
      jobId: 'job-2',
      seq: 1,
      audio: Buffer.from('RIFF'),
      mimeType: 'audio/x-wav',
    });
    const p2 = await uploadDeVoz({
      tenantId: 'org-1',
      conversationId: 'conv-1',
      jobId: 'job-3',
      seq: 1,
      audio: Buffer.from('RIFF'),
      mimeType: 'audio/wav; codecs=1',
    });

    expect(p1).toBe('org-1/conv-1/voz-agente-job-2-1.wav');
    expect(p2).toBe('org-1/conv-1/voz-agente-job-3-1.wav');
  });

  it('mantém .ogg para audio/ogg e .mp3 para audio/mpeg', async () => {
    const ogg = await uploadDeVoz({
      tenantId: 'org-1',
      conversationId: 'conv-1',
      jobId: 'job-4',
      seq: 1,
      audio: Buffer.from('OggS'),
      mimeType: 'audio/ogg;codecs=opus',
    });
    const mp3 = await uploadDeVoz({
      tenantId: 'org-1',
      conversationId: 'conv-1',
      jobId: 'job-5',
      seq: 1,
      audio: Buffer.from('ID3'),
      mimeType: 'audio/mpeg',
    });

    expect(ogg).toBe('org-1/conv-1/voz-agente-job-4-1.ogg');
    expect(mp3).toBe('org-1/conv-1/voz-agente-job-5-1.mp3');
  });
});
