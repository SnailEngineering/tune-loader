import { useState } from 'react';
import { coverUrl } from '@shared/ipc';
import { NoteIcon } from './icons';

export function Cover({
  id,
  tag,
  size = 300,
  label,
}: {
  id: string;
  tag?: string;
  size?: number;
  label: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!tag || failed) {
    return (
      <div className="cover cover--placeholder" aria-label={label} role="img">
        <NoteIcon />
      </div>
    );
  }
  return (
    <img
      className="cover"
      src={coverUrl(id, tag, size)}
      alt={label}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}
