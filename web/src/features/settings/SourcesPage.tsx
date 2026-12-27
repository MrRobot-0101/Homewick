import { Link } from 'react-router-dom';
import { isRefusal } from '../../lib/api';
import { safeHref } from '../../lib/safeLink';
import { useModuleEnabled } from '../../shell/areas';
import { LoadingBlock } from '../../ui';
import { ErrorNote, Panel } from './components';
import { useSourceCredits } from './integrations';

/** Settings → About → Sources and acknowledgements: whose information Homewick shows here, with the credit each asks for. */
export function SourcesPage() {
  const q = useSourceCredits();
  const discover = useModuleEnabled()('discover');
  if (q.isLoading) return <LoadingBlock />;
  if (!q.data || isRefusal(q.error)) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  return (
    <Panel>
      <dl className="int-credits">
        {q.data.map((c) => (
          <div key={`${c.use} ${c.text}`}>
            <dt>{c.use}</dt>
            <dd>
              <a href={safeHref(c.url)} target="_blank" rel="noopener noreferrer">
                {c.text}
              </a>
              {c.licence ? `, ${c.licence}` : ''}
            </dd>
          </div>
        ))}
      </dl>
      {discover && (
        <p>
          <Link to="/discover/credits">Where places and events come from</Link>
        </p>
      )}
    </Panel>
  );
}
