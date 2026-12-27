import { Link, Navigate } from 'react-router-dom';
import { IntegrationHealthList } from '../admin/IntegrationHealthList';
import { LoadingBlock } from '../../ui';
import { ProvidersPanel } from './ProvidersPanel';
import { useIntegrations } from './integrations';

/** Settings → Integrations → Server diagnostics: for whoever runs the server, and only where they switched it on. */
export function ServerDiagnostics() {
  const v = useIntegrations();
  if (v.isLoading) return <LoadingBlock />;
  if (!v.data?.diagnostics) return <Navigate to="/settings/integrations" replace />;
  return (
    <>
      <IntegrationHealthList />
      <ProvidersPanel />
      <p>
        <Link to="/discover/sources">Event and offer collection</Link>
      </p>
    </>
  );
}
