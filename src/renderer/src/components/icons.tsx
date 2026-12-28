import type { ReactNode } from 'react';

/**
 * Our own symbols, drawn in the color of the text around them: the emoji for these are nearly
 * black, and vanish on a dark background. Decoration only, so say the meaning in words too.
 */
function Icon({ name, children }: { name: string; children: ReactNode }) {
  return (
    <svg className="icon" data-icon={name} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export const NoteIcon = () => (
  <Icon name="note">
    <path d="M9 18V5l11-2v13M9 9l11-2" />
    <ellipse className="icon__solid" cx="6" cy="18" rx="3" ry="2.6" />
    <ellipse className="icon__solid" cx="17" cy="16" rx="3" ry="2.6" />
  </Icon>
);

export const BookIcon = () => (
  <Icon name="book">
    <path d="M12 6.5C9.5 4.5 6 4 2.5 4.5v14c3.5-.5 7 0 9.5 2 2.5-2 6-2.5 9.5-2v-14C18 4 14.5 4.5 12 6.5zM12 6.5v14" />
  </Icon>
);

export const PlusIcon = () => (
  <Icon name="plus">
    <path d="M12 4v16M4 12h16" strokeWidth="3.5" />
  </Icon>
);

/** A memory card: the cut corner and the contacts. */
export const CardIcon = () => (
  <Icon name="card">
    <path d="M4 4a2 2 0 0 1 2-2h8.5L20 7.5V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
    <path d="M8 6v4M11.5 6v4M15 8v2" />
  </Icon>
);

export const PlaylistAddIcon = () => (
  <Icon name="playlist-add">
    <path d="M3 6h13M3 12h8M3 18h8M18 12v9M13.5 16.5h9" />
  </Icon>
);

/** In place of a button's symbol while its pick is being checked. */
export const Spinner = () => <span className="spinner" aria-hidden />;
