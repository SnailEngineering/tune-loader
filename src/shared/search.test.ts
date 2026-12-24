import { describe, expect, it } from 'vitest';
import { searchIndex, searchLibrary } from './search';
import type { AlbumSummary, ArtistSummary, PlaylistSummary } from './library';

const ref = { source: 'folder' as const, serverId: 's' };
const album = (name: string, albumArtist = 'Someone', id = name): AlbumSummary => ({
  ...ref,
  id,
  name,
  sortName: name.toLowerCase(),
  albumArtist,
  albumArtistIds: [],
});
const artist = (name: string): ArtistSummary => ({ ...ref, id: name, name, sortName: name });
const playlist = (name: string): PlaylistSummary => ({ ...ref, id: name, name });

function find(term: string, albums: AlbumSummary[], artists: string[] = [], lists: string[] = []) {
  const found = searchLibrary(
    searchIndex({ albums, artists: artists.map(artist), playlists: lists.map(playlist) }),
    term,
  );
  return {
    albums: found.albums.map((a) => a.name),
    artists: found.artists.map((a) => a.name),
    playlists: found.playlists.map((p) => p.name),
  };
}
const names = (term: string, ...all: string[]) =>
  find(
    term,
    all.map((n) => album(n)),
  ).albums;

describe('searchLibrary', () => {
  it('ignores accents and case', () => {
    expect(names('eCLair', 'Éclair', 'Toast')).toEqual(['Éclair']);
    expect(names('éclair', 'Eclair')).toEqual(['Eclair']);
  });

  it('matches word starts in the name or the artist, and anything inside the name', () => {
    const albums = [album('Night Songs', 'The Bears'), album('Daytime', 'Nightingale')];
    expect(find('nig', albums).albums).toEqual(['Night Songs', 'Daytime']);
    expect(find('ongs', albums).albums).toEqual(['Night Songs']);
    // Inside an artist's name is not enough.
    expect(find('gale', albums).albums).toEqual([]);
  });

  it('wants every word, over name and artist together', () => {
    const albums = [album('Night Songs', 'The Bears'), album('Night Drive', 'Cars')];
    expect(find('bears night', albums).albums).toEqual(['Night Songs']);
    expect(find('night boats', albums).albums).toEqual([]);
  });

  it('finds artists and playlists too', () => {
    expect(find('be', [], ['The Bears', 'Cars'], ['🌙 Bedtime', 'Road Trip'])).toMatchObject({
      artists: ['The Bears'],
      playlists: ['🌙 Bedtime'],
    });
  });

  it('allows small typos in longer words', () => {
    const all = ['Dinosaur Stomp', 'Lullabies'];
    expect(names('dinasaur', ...all)).toEqual(['Dinosaur Stomp']); // one letter wrong
    expect(names('dinsoaur', ...all)).toEqual(['Dinosaur Stomp']); // two swapped
    expect(names('dinasor', ...all)).toEqual([]); // two in a word of seven
    expect(names('dynasaur', ...all)).toEqual(['Dinosaur Stomp']); // two in a word of eight
    expect(names('stmop', ...all)).toEqual(['Dinosaur Stomp']);
    expect(names('lulabi', ...all)).toEqual(['Lullabies']); // a word's beginning
  });

  it('never guesses at short words', () => {
    expect(names('cet', 'Cat Songs')).toEqual([]);
  });

  it('only guesses when little else is found', () => {
    const bears = [1, 2, 3, 4, 5].map((n) => album(`Bear ${n}`));
    expect(find('bear', [...bears, album('Beer')]).albums).not.toContain('Beer');
    expect(find('bear', [album('Bear'), album('Beer')]).albums).toEqual(['Bear', 'Beer']);
  });

  it('puts the best first', () => {
    expect(names('star', 'Mustard', 'Little Star', 'Stir it up', 'Star Time')).toEqual([
      'Star Time',
      'Little Star',
      'Mustard',
      'Stir it up', // a letter off
    ]);
    expect(names('stars', 'Stairs', 'My Stars', 'Stars')).toEqual(['Stars', 'My Stars', 'Stairs']);
  });

  it('gives at most 50 of a kind, and nothing for nothing', () => {
    const many = Array.from({ length: 80 }, (_, n) => `Song ${n}`);
    expect(names('song', ...many)).toHaveLength(50);
    expect(names('  ', ...many)).toEqual([]);
    expect(names('?!', ...many)).toEqual([]);
  });

  it('works with letters that are not Latin', () => {
    expect(names('こども', 'こどものうた', 'Toast')).toEqual(['こどものうた']);
    expect(names('пес', 'Песни', 'Toast')).toEqual(['Песни']);
  });

  it('is quick over a big library', () => {
    const words = ['night', 'dinosaur', 'lullaby', 'adventure', 'song', 'rocket', 'bedtime'];
    const albums = Array.from({ length: 5000 }, (_, n) =>
      album(`${words[n % 7]} ${words[(n * 3) % 7]} ${n}`, `${words[(n * 5) % 7]} band`, `${n}`),
    );
    const index = searchIndex({ albums, artists: [], playlists: [] });
    const from = performance.now();
    for (const term of ['n', 'din', 'dinasaur rocet', 'xylophone']) searchLibrary(index, term);
    expect(performance.now() - from).toBeLessThan(4 * 50);
  });
});
