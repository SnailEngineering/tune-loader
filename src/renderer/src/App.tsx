import { useEffect, useState } from 'react';
import type { AppInfo } from '@shared/ipc';

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [pong, setPong] = useState<string>('');

  useEffect(() => {
    void window.api.appInfo().then(setInfo);
    void window.api.ping('hello').then(setPong);
  }, []);

  return (
    <main className="hello">
      <h1>Hello from Tune Loader</h1>
      <p data-testid="pong">{pong}</p>
      {info && (
        <p className="muted">
          v{info.version} · {info.platform}/{info.arch}
        </p>
      )}
    </main>
  );
}
