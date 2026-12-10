import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import NodeID3 from 'node-id3';
import { afterAll, describe, expect, it } from 'vitest';
import { mp3Duration } from './mp3';
import { id3v1, stripTrailingTags, tagMp3 } from './tagger';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const dir = mkdtempSync(join(tmpdir(), 'tagger-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function makeMp3(name: string, seconds: number, args: string[] = ['-b:a', '320k']): Buffer {
  const out = join(dir, name);
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${seconds}`,
    '-ac',
    '2',
    '-ar',
    '44100',
    '-c:a',
    'libmp3lame',
    ...args,
    '-id3v2_version',
    '4',
    '-metadata',
    'title=Old Title',
    '-write_id3v1',
    '1',
    out,
  ]);
  return readFileSync(out);
}

describe('id3v1', () => {
  it('is 128 bytes, Latin-1 folded, with a v1.1 track number', () => {
    const t = id3v1({
      title: 'Café Señor 🎉',
      artists: ['Ñandú'],
      album: 'X',
      albumArtist: 'Y',
      trackNumber: 7,
      year: 2021,
    });
    expect(t).toHaveLength(128);
    expect(t.toString('latin1', 0, 3)).toBe('TAG');
    expect(t.toString('latin1', 3, 33).replace(/\0+$/, '')).toBe('Cafe Senor ??');
    expect(t[125]).toBe(0);
    expect(t[126]).toBe(7);
  });
});

describe.skipIf(!hasFfmpeg)('tagMp3 + mp3Duration (ffmpeg-generated audio)', () => {
  it('replaces v2.4 tags with v2.3 + v1.1 and embedded art, without touching audio', () => {
    const src = makeMp3('src.mp3', 3);
    const cover = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(200).fill(1), 0xff, 0xd9]);
    const out = tagMp3(
      src,
      {
        title: 'Good Morning Sun',
        artists: ['Sunny Band'],
        album: 'Happy Songs',
        albumArtist: 'Sunny Band',
        trackNumber: 1,
        trackTotal: 10,
        discNumber: 1,
        discTotal: 2,
        year: 2019,
        genre: 'Children',
        cover,
      },
      { v1: true },
    );
    expect(out.toString('latin1', 0, 3)).toBe('ID3');
    expect(out[3]).toBe(3); // ID3v2.3
    expect(out.toString('latin1', out.length - 128, out.length - 125)).toBe('TAG');
    const read = NodeID3.read(out);
    expect(read).toMatchObject({
      title: 'Good Morning Sun',
      album: 'Happy Songs',
      performerInfo: 'Sunny Band',
      trackNumber: '1/10',
      partOfSet: '1/2',
      year: '2019',
    });
    expect(typeof read.image === 'object' && read.image.imageBuffer.equals(cover)).toBe(true);

    const p = join(dir, 'out.mp3');
    writeFileSync(p, out);
    const probe = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format_tags=title', '-of', 'default=nw=1:nk=1', p],
      { encoding: 'utf8' },
    );
    expect(probe.trim()).toBe('Good Morning Sun');
    expect(mp3Duration(out)).toBeCloseTo(mp3Duration(src)!, 1);
  });

  it('retagging is idempotent in size', () => {
    const src = makeMp3('idem.mp3', 1);
    const data = { title: 'T', artists: ['A'], album: 'B', albumArtist: 'A' };
    const once = tagMp3(src, data, { v1: true });
    expect(tagMp3(once, data, { v1: true }).length).toBe(once.length);
    expect(stripTrailingTags(once).length).toBe(once.length - 128);
  });

  it('measures duration within a frame for CBR and VBR, and detects truncation', () => {
    const cbr = makeMp3('cbr.mp3', 6);
    const vbr = makeMp3('vbr.mp3', 6, ['-q:a', '2']);
    expect(mp3Duration(cbr)).toBeGreaterThan(5.9);
    expect(mp3Duration(cbr)).toBeLessThan(6.1);
    expect(mp3Duration(vbr)).toBeGreaterThan(5.9);
    expect(mp3Duration(vbr)).toBeLessThan(6.1);
    expect(mp3Duration(cbr.subarray(0, Math.floor(cbr.length / 2)))).toBeLessThan(3.5);
    expect(mp3Duration(Buffer.from('not audio at all'))).toBeNull();
  });
});
