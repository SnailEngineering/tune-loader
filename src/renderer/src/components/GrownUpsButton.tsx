import { isNews, useUpdate } from '../useUpdate';

/**
 * The way to the grown-ups' screens. A dot says there is something for them there, and no more:
 * kids can't do anything about an update.
 */
export function GrownUpsButton({ onClick }: { onClick: () => void }) {
  const news = isNews(useUpdate());
  return (
    <button className="link" onClick={onClick}>
      Grown-ups
      {news && <span className="dot" role="img" aria-label="update ready" title="Update ready" />}
    </button>
  );
}
