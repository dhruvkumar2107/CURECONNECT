import React from 'react';
import { api } from '../api';
import { AuthPanel, useSession } from '../session';
import type { AuditEntry } from '../types';
import { Empty, ErrorState, PageHead, Skeletons, dateTime, useAsync } from '../ui';

function Activity() {
  const a = useAsync(() => api.get<{ entries: AuditEntry[] }>('/audit'), []);
  if (a.loading && !a.data) return <Skeletons n={3} h={44} />;
  if (a.error) return <ErrorState message={a.error} onRetry={() => void a.reload()} />;
  const e = a.data?.entries ?? [];
  if (!e.length) return <Empty icon={null} title="No activity yet">Sensitive actions on your data are listed here.</Empty>;
  return (
    <div className="table-wrap"><table><thead><tr><th>When</th><th>Action</th><th>By</th><th>Detail</th></tr></thead><tbody>
      {e.map((x) => <tr key={x.id}><td className="nowrap">{dateTime(x.at)}</td><td><code>{x.action}</code></td><td>{x.actorRole}</td><td className="small muted">{x.targetType} {Object.keys(x.meta ?? {}).length ? JSON.stringify(x.meta) : ''}</td></tr>)}
    </tbody></table></div>
  );
}

export function AccountPage() {
  const { user, loading } = useSession();
  return (
    <div className="stack">
      <PageHead title="Account &amp; activity">Your sign-in details and a log of sensitive actions on your data, such as who opened a stored document.</PageHead>
      {loading ? <Skeletons n={2} /> : !user ? <AuthPanel reason="Sign in to see your account." /> : (
        <>
          <div className="card"><dl className="kv" style={{ margin: 0 }}><dt>Name</dt><dd>{user.name}</dd><dt>Email</dt><dd>{user.email}</dd><dt>Account type</dt><dd>{user.role === 'partner' ? 'Pharmacy' : user.role === 'admin' ? 'Administrator' : 'Customer'}</dd></dl></div>
          <div className="card stack-sm"><h2>Activity log</h2><Activity /></div>
        </>
      )}
    </div>
  );
}
