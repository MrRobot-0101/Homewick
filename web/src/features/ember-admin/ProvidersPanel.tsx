/** AI providers: add, edit, test, and the models each one offers (with the admin's prices). */
import { useState } from 'react';
import { Cloud, HardDrive, Pencil, PlugZap, RefreshCw, Trash2 } from 'lucide-react';
import type { EmberAdminState, EmberModel, EmberProvider, EmberProviderInput, EmberProviderKind } from '@hearth/shared';
import { Button, Checkbox, EmptyState, Field, IconButton, Modal, Select, TextInput, confirmDialog, toast } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { FormGroup, Notice, Panel, Pill, SecretInput } from '../settings/components';
import { CURRENCY_SYMBOL, fetchModels, useProviderMutations } from './data';
import { isPlusRequired, PlusBadge, PlusNotice, useFeature } from '../../lib/licence';
import { Advanced, NumberField } from './parts';

const HEALTH_TONE = { ok: 'success', warning: 'warning', error: 'danger', unknown: 'neutral' } as const;

export function ProvidersPanel({ state }: { state: EmberAdminState }) {
  const m = useProviderMutations();
  const [editing, setEditing] = useState<EmberProvider | 'new' | null>(null);
  // On Free, say so up front rather than after the form is filled in.
  const plus = useFeature('ember.aiProviders').access === 'full';
  return (
    <SettingsSection
      title="AI providers"
      description="A cloud service with an API key, or a model on your own network (Ollama, LM Studio)."
      actions={
        <Button onClick={() => setEditing('new')} disabled={!plus}>
          Add a provider
          {!plus && <PlusBadge />}
        </Button>
      }
    >
      {!plus && <PlusNotice feature="ember.aiProviders" compact />}
      <Panel flush>
        {state.providers.length === 0 ? (
          <EmptyState icon={<PlugZap />} title="No AI provider yet" body="Add a provider to chat with Ember." />
        ) : (
          <ul className="emb-rows">
            {state.providers.map((p) => (
              <li key={p.id} className="emb-row">
                <span className="emb-row__icon" aria-hidden>
                  {p.location === 'local' ? <HardDrive size={18} /> : <Cloud size={18} />}
                </span>
                <span className="emb-row__text">
                  <strong>{p.label}</strong>
                  <span className="set-hint">
                    {state.catalog.find((c) => c.kind === p.kind)?.label} · {p.location === 'local' ? 'on your network' : 'cloud'} · {p.models.length} model{p.models.length === 1 ? '' : 's'}
                    {!p.enabled && ' · switched off'}
                  </span>
                  {p.health.message && (
                    <span>
                      <Pill tone={HEALTH_TONE[p.health.status]}>{p.health.message}</Pill>
                    </span>
                  )}
                </span>
                <span className="emb-row__actions">
                  <IconButton label={`Test ${p.label}`} onClick={() => m.test.mutate(p.id)} disabled={m.test.isPending}>
                    <RefreshCw size={16} />
                  </IconButton>
                  <IconButton label={`Edit ${p.label}`} onClick={() => setEditing(p)}>
                    <Pencil size={16} />
                  </IconButton>
                  <IconButton
                    label={`Remove ${p.label}`}
                    onClick={async () => {
                      if (await confirmDialog({ title: `Remove ${p.label}?`, body: 'Its key is deleted, and any routing that used it is cleared.', confirmLabel: 'Remove', danger: true })) m.remove.mutate(p.id);
                    }}
                  >
                    <Trash2 size={16} />
                  </IconButton>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {editing && <ProviderEditor state={state} provider={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </SettingsSection>
  );
}

const blankModel = (id: string): EmberModel => ({ id, label: id, inputPricePerMillion: null, outputPricePerMillion: null, tools: true, contextTokens: null });

function ProviderEditor({ state, provider, onClose }: { state: EmberAdminState; provider: EmberProvider | null; onClose: () => void }) {
  const m = useProviderMutations();
  const [kind, setKind] = useState<EmberProviderKind>(provider?.kind ?? 'openai');
  const info = state.catalog.find((c) => c.kind === kind)!;
  const [label, setLabel] = useState(provider?.label ?? '');
  const [location, setLocation] = useState(provider?.location ?? info.location);
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl || '');
  const [apiKey, setApiKey] = useState(provider?.apiKey ?? '');
  const [enabled, setEnabled] = useState(provider?.enabled ?? true);
  const [models, setModels] = useState<EmberModel[]>(provider?.models ?? []);
  const [newModel, setNewModel] = useState('');
  const [available, setAvailable] = useState<string[] | null>(null);
  const [timeout, setTimeoutSeconds] = useState<number | null>(provider?.timeoutSeconds ?? null);
  const [rpm, setRpm] = useState<number | null>(provider?.requestsPerMinute ?? null);
  const [retries, setRetries] = useState<number | null>(provider?.retries ?? null);
  const sym = CURRENCY_SYMBOL[state.config.currency] ?? '';
  const isLocal = info.baseUrlEditable && (kind !== 'custom' ? true : location === 'local');
  const saving = m.create.isPending || m.update.isPending;

  const setModel = (i: number, patch: Partial<EmberModel>) => setModels((list) => list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const addModel = (id: string) => {
    const t = id.trim();
    if (!t || models.some((x) => x.id === t)) return;
    setModels((list) => [...list, blankModel(t)]);
    setNewModel('');
  };

  async function loadModels() {
    if (!provider) return;
    let failure = 'Could not list the models';
    const r = await fetchModels(provider.id).catch((err: unknown) => {
      if (isPlusRequired(err)) failure = err.message;
      return null;
    });
    if (!r?.ok) return toast(r?.message ?? failure, 'error');
    setAvailable(r.models);
  }

  function submit() {
    const input: EmberProviderInput = {
      kind,
      label: label.trim() || undefined,
      ...(kind === 'custom' ? { location } : {}),
      ...(info.baseUrlEditable ? { baseUrl: baseUrl.trim() } : {}),
      apiKey,
      enabled,
      models,
      ...(timeout !== null ? { timeoutSeconds: timeout } : {}),
      ...(rpm !== null ? { requestsPerMinute: rpm } : {}),
      ...(retries !== null ? { retries } : {}),
    };
    const after = { onSuccess: onClose };
    if (provider) m.update.mutate({ id: provider.id, input }, after);
    else m.create.mutate(input, after);
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={provider ? `Edit ${provider.label}` : 'Add an AI provider'}
      footer={
        <div className="set-buttons set-buttons--end">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={submit}>
            Save
          </Button>
        </div>
      }
    >
      <div className="set-form">
        {!provider && (
          <Field label="Provider">
            <Select
              value={kind}
              onChange={(e) => {
                const k = e.target.value as EmberProviderKind;
                setKind(k);
                setLocation(state.catalog.find((c) => c.kind === k)!.location);
              }}
            >
              {state.catalog.map((c) => (
                <option key={c.kind} value={c.kind}>
                  {c.label}
                  {c.location === 'local' && !c.label.includes('on your network') ? ' (on your network)' : ''}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Name" hint="Shown in Settings and the usage dashboard.">
          <TextInput value={label} placeholder={info.label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        {kind === 'custom' && (
          <FormGroup label="Where it runs">
            <Select aria-label="Where it runs" value={location} onChange={(e) => setLocation(e.target.value as 'local' | 'cloud')}>
              <option value="local">On my network</option>
              <option value="cloud">A cloud service (https only)</option>
            </Select>
          </FormGroup>
        )}
        {info.baseUrlEditable && (
          <Field
            label="Address"
            hint={isLocal ? 'For example http://192.168.1.20:11434/v1. Only addresses on your network work.' : 'The service’s OpenAI-compatible address, starting https://'}
          >
            <TextInput value={baseUrl} placeholder={info.defaultBaseUrl || 'https://…/v1'} inputMode="url" onChange={(e) => setBaseUrl(e.target.value)} />
          </Field>
        )}
        <Field label={info.needsKey ? 'API key' : 'API key (if your server needs one)'} hint={provider?.apiKey ? 'Leave as it is to keep the saved key.' : info.helpUrl ? `Get one from ${new URL(info.helpUrl).host}.` : undefined}>
          <SecretInput value={apiKey} onChange={setApiKey} placeholder={provider && !provider.apiKey && kind === 'anthropic' ? 'Using the key in Settings → Integrations' : 'Paste the key'} />
        </Field>
        <Checkbox checked={enabled} onChange={setEnabled} label="Switched on" />

        <div className="set-subhead">Models</div>
        <p className="set-hint">
          Prices are per million tokens, in {state.config.currency}. Without prices, cloud models can’t be used while a spending limit is set.
        </p>
        {models.length === 0 && <Notice tone="info">No models yet.</Notice>}
        {models.map((x, i) => (
          <div key={x.id} className="emb-model">
            <div className="emb-model__head">
              <strong className="emb-model__id">{x.id}</strong>
              <IconButton label={`Remove ${x.id}`} onClick={() => setModels((list) => list.filter((_, j) => j !== i))}>
                <Trash2 size={16} />
              </IconButton>
            </div>
            {!isLocal && (
              <div className="set-grid2">
                <NumberField label="Input, per million" prefix={sym} nullable step={0.01} value={x.inputPricePerMillion} onChange={(v) => setModel(i, { inputPricePerMillion: v })} />
                <NumberField label="Output, per million" prefix={sym} nullable step={0.01} value={x.outputPricePerMillion} onChange={(v) => setModel(i, { outputPricePerMillion: v })} />
              </div>
            )}
            <Checkbox checked={x.tools} onChange={(v) => setModel(i, { tools: v })} label="Can use Homewick's tools (look things up, add to lists)" />
          </div>
        ))}
        <div className="set-inline set-inline--grow">
          <TextInput aria-label="Model name" placeholder="Model name, as the provider writes it" value={newModel} onChange={(e) => setNewModel(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addModel(newModel)} />
          <Button onClick={() => addModel(newModel)} disabled={!newModel.trim()}>
            Add
          </Button>
        </div>
        {provider && (
          <div className="set-buttons">
            <Button variant="ghost" onClick={loadModels}>
              List the provider’s models
            </Button>
          </div>
        )}
        {available && (
          <Select aria-label="Pick a model the provider offers" value="" onChange={(e) => addModel(e.target.value)}>
            <option value="">{available.length ? `Pick one of ${available.length}…` : 'The provider listed no models'}</option>
            {available.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </Select>
        )}
        <Advanced>
          <div className="set-grid2">
            <NumberField label="Timeout (seconds)" min={5} max={600} nullable value={timeout} onChange={setTimeoutSeconds} />
            <NumberField label="Requests a minute" min={1} max={600} nullable value={rpm} onChange={setRpm} />
            <NumberField label="Retries when busy" min={0} max={2} nullable value={retries} onChange={setRetries} />
          </div>
        </Advanced>
      </div>
    </Modal>
  );
}
