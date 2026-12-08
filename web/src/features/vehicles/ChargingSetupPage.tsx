import { useEffect, useState, type FormEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import type { ChargingSetup, ChargingSetupInput, ChargingTariffMode, FuelPriceFigure, FuelPriceMode } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { Button, Card, Field, LoadingBlock, Page, SegmentedControl, Select, Switch, TextArea, TextInput, toast, toastError } from '../../ui';
import { calls, useAct, useChargingSetup, usePrices } from './api';
import { ago, longDate, parseNum, rate, str } from './format';
import { BackLink, LoadError, MoreOptions, NumField, Pill } from './parts';
import { PriceChart, pricesVary } from './PriceChart';

const MODES: { value: ChargingTariffMode; label: string }[] = [
  { value: 'standard', label: 'One price' },
  { value: 'overnight', label: 'Overnight rate' },
  { value: 'agile', label: 'Half-hourly' },
];
const MODE_HELP: Record<ChargingTariffMode, string> = {
  standard: 'The same price whenever you charge.',
  overnight: 'An electric-car or Economy 7 tariff with cheaper hours overnight, such as Intelligent Octopus Go or EDF GoElectric.',
  agile: 'Octopus Agile, where the price changes every half hour. Homewick fetches the prices from Octopus — no account details needed.',
};
const isClock = (text: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(text);

interface Draft {
  mode: ChargingTariffMode;
  rateSource: 'household' | 'own';
  standardRate: string;
  peakStart: string;
  peakEnd: string;
  peakRate: string;
  homeChargerKw: string;
  chargingLossPercent: string;
  fuelPriceMode: FuelPriceMode;
  offPeakStart: string;
  offPeakEnd: string;
  offPeakRate: string;
  agileRegion: string;
  eveningNotify: boolean;
  eveningNotifyTime: string;
  lowBatteryNudge: boolean;
  lowBatteryPercent: string;
  petrolPence: string;
  dieselPence: string;
}
const toDraft = (s: ChargingSetup): Draft => ({
  mode: s.mode,
  rateSource: s.rateSource,
  standardRate: str(s.standardRate),
  peakStart: s.peakStart,
  peakEnd: s.peakEnd,
  peakRate: str(s.peakRate),
  homeChargerKw: str(s.homeChargerKw),
  chargingLossPercent: str(s.chargingLossPercent),
  fuelPriceMode: s.fuelPriceMode,
  offPeakStart: s.offPeakStart,
  offPeakEnd: s.offPeakEnd,
  offPeakRate: str(s.offPeakRate),
  agileRegion: s.agileRegion ?? '',
  eveningNotify: s.eveningNotify,
  eveningNotifyTime: s.eveningNotifyTime,
  lowBatteryNudge: s.lowBatteryNudge,
  lowBatteryPercent: str(s.lowBatteryPercent),
  petrolPence: str(s.petrolPence),
  dieselPence: str(s.dieselPence),
});

function SetupForm({ setup }: { setup: ChargingSetup }) {
  const { isAdmin } = useAuth();
  const save = useAct(calls.saveSetup);
  const refresh = useAct(calls.refreshPrices);
  const prices = usePrices(setup.ready).data;
  const [d, setD] = useState<Draft>(() => toDraft(setup));
  const [showErrors, setShowErrors] = useState(false);
  const [dirty, setDirty] = useState(false);
  // Follow the server (another grown-up may be editing too) unless this form has unsaved changes.
  useEffect(() => {
    if (!dirty) setD(toDraft(setup));
  }, [setup, dirty]);

  const set = (patch: Partial<Draft>) => {
    setDirty(true);
    setD((x) => ({ ...x, ...patch }));
  };
  const n = {
    standardRate: parseNum(d.standardRate),
    offPeakRate: parseNum(d.offPeakRate),
    peakRate: parseNum(d.peakRate),
    homeChargerKw: parseNum(d.homeChargerKw),
    chargingLossPercent: parseNum(d.chargingLossPercent),
    lowBatteryPercent: parseNum(d.lowBatteryPercent),
    petrolPence: parseNum(d.petrolPence),
    dieselPence: parseNum(d.dieselPence),
  };
  const badRate = (x: number | null) => Number.isNaN(x) || (x !== null && (x < 0 || x > 200));
  const useHousehold = setup.householdRate !== null && d.rateSource === 'household';
  const needsStandard = !useHousehold && setup.householdRate === null && d.mode !== 'agile';
  const ownNeeded = setup.householdRate !== null && d.rateSource === 'own' && d.mode !== 'agile';
  const errors = {
    standardRate: badRate(n.standardRate) ? 'Pence a unit, such as 24.5' : (needsStandard || ownNeeded) && n.standardRate === null ? 'It is on your bill as the unit rate, in pence per kWh' : null,
    peakRate: d.mode === 'overnight' && badRate(n.peakRate) ? 'Pence a unit, such as 38' : null,
    peakEnd: d.mode === 'overnight' && n.peakRate !== null && !Number.isNaN(n.peakRate) && (!isClock(d.peakStart) || !isClock(d.peakEnd) || d.peakStart === d.peakEnd) ? 'Two different times' : null,
    homeChargerKw: Number.isNaN(n.homeChargerKw) || n.homeChargerKw === null || n.homeChargerKw < 1 || n.homeChargerKw > 50 ? 'kW, such as 7.4' : null,
    chargingLossPercent: Number.isNaN(n.chargingLossPercent) || n.chargingLossPercent === null || n.chargingLossPercent < 0 || n.chargingLossPercent > 40 ? '0 to 40' : null,
    offPeakRate: d.mode !== 'overnight' ? null : badRate(n.offPeakRate) || n.offPeakRate === null ? 'Pence a unit, such as 7' : null,
    offPeakStart: d.mode === 'overnight' && !isClock(d.offPeakStart) ? 'A time' : null,
    offPeakEnd: d.mode === 'overnight' && (!isClock(d.offPeakEnd) || d.offPeakEnd === d.offPeakStart) ? 'A different time' : null,
    agileRegion: d.mode === 'agile' && !d.agileRegion ? 'Pick your region' : null,
    eveningNotifyTime: d.eveningNotify && !isClock(d.eveningNotifyTime) ? 'A time' : null,
    lowBatteryPercent: Number.isNaN(n.lowBatteryPercent) || n.lowBatteryPercent === null || !Number.isInteger(n.lowBatteryPercent) || n.lowBatteryPercent < 5 || n.lowBatteryPercent > 90 ? '5 to 90' : null,
    petrolPence: Number.isNaN(n.petrolPence) || n.petrolPence === null || n.petrolPence < 50 || n.petrolPence > 500 ? 'Pence a litre, such as 140' : null,
    dieselPence: Number.isNaN(n.dieselPence) || n.dieselPence === null || n.dieselPence < 50 || n.dieselPence > 500 ? 'Pence a litre, such as 148' : null,
  };
  const err = (key: keyof typeof errors) => (showErrors ? errors[key] : null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (Object.values(errors).some(Boolean)) return toast('Have a look at the boxes marked in red', 'error');
    const input: ChargingSetupInput = {
      mode: d.mode,
      rateSource: setup.householdRate === null ? 'own' : d.rateSource,
      standardRate: n.standardRate,
      homeChargerKw: n.homeChargerKw!,
      chargingLossPercent: n.chargingLossPercent!,
      fuelPriceMode: d.fuelPriceMode,
      eveningNotify: d.eveningNotify,
      lowBatteryNudge: d.lowBatteryNudge,
      lowBatteryPercent: n.lowBatteryPercent!,
      petrolPence: n.petrolPence!,
      dieselPence: n.dieselPence!,
    };
    if (isClock(d.eveningNotifyTime)) input.eveningNotifyTime = d.eveningNotifyTime;
    if (d.mode === 'overnight') {
      Object.assign(input, { offPeakStart: d.offPeakStart, offPeakEnd: d.offPeakEnd, offPeakRate: n.offPeakRate, peakRate: n.peakRate });
      if (n.peakRate !== null) Object.assign(input, { peakStart: d.peakStart, peakEnd: d.peakEnd });
    }
    if (d.mode === 'agile') input.agileRegion = d.agileRegion;
    save.mutate(input, {
      onSuccess: () => {
        setDirty(false);
        setShowErrors(false);
        toast('Saved', 'success');
      },
      onError: toastError,
    });
  };

  const fetched = ago(setup.agile.fetchedAt);

  return (
    <div className="veh-grid">
      <form className="veh-col" onSubmit={submit} noValidate>
        <Card className="veh-form">
          <div className="veh-cardhead">
            <h2>What you pay</h2>
          </div>
          <div className="veh-fieldset">
            <div className="veh-tabs">
              <SegmentedControl options={MODES} value={d.mode} onChange={(mode) => set({ mode })} />
            </div>
            <p className="veh-footnote">{MODE_HELP[d.mode]}</p>
          </div>

          {d.mode !== 'agile' && setup.householdRate !== null && (
            <div className="veh-fieldset">
              <SegmentedControl
                size="sm"
                options={[
                  { value: 'household', label: `Our energy bill (${rate(setup.householdRate)})` },
                  { value: 'own', label: 'A different price' },
                ]}
                value={d.rateSource}
                onChange={(rateSource) => set({ rateSource })}
              />
              <p className="veh-footnote">
                {d.rateSource === 'household'
                  ? `Uses the unit rate from your energy tariff under Renewals & bills, so you only type it in once.${d.mode === 'overnight' ? ' That is the daytime price; add the overnight price below.' : ''}`
                  : 'For a car charged on a different meter or tariff.'}
              </p>
            </div>
          )}

          {d.mode !== 'agile' && !useHousehold && (
            <NumField
              label={d.mode === 'overnight' ? 'Daytime price' : 'Price'}
              value={d.standardRate}
              onChange={(standardRate) => set({ standardRate })}
              after="p a unit"
              placeholder="24.5"
              error={err('standardRate')}
              hint="The unit rate on your electricity bill, in pence per kWh, including VAT."
            />
          )}

          {d.mode === 'overnight' && (
            <div className="veh-form__row veh-form__row--3">
              <NumField label="Overnight price" value={d.offPeakRate} onChange={(offPeakRate) => set({ offPeakRate })} after="p a unit" placeholder="7" error={err('offPeakRate')} />
              <Field label="From" error={err('offPeakStart')}>
                <TextInput type="time" value={d.offPeakStart} onChange={(e) => set({ offPeakStart: e.target.value })} />
              </Field>
              <Field label="Until" error={err('offPeakEnd')}>
                <TextInput type="time" value={d.offPeakEnd} onChange={(e) => set({ offPeakEnd: e.target.value })} />
              </Field>
            </div>
          )}

          {d.mode === 'overnight' && (
            <MoreOptions label="More options: a dearer peak time">
              <p className="veh-footnote">Some tariffs charge more at busy times, often 4pm to 7pm. Add it so Homewick never suggests charging then. Leave the price empty if yours has no peak.</p>
              <div className="veh-form__row veh-form__row--3">
                <NumField label="Peak price" value={d.peakRate} onChange={(peakRate) => set({ peakRate })} after="p a unit" placeholder="None" error={err('peakRate')} />
                <Field label="From">
                  <TextInput type="time" value={d.peakStart} onChange={(e) => set({ peakStart: e.target.value })} />
                </Field>
                <Field label="Until" error={err('peakEnd')}>
                  <TextInput type="time" value={d.peakEnd} onChange={(e) => set({ peakEnd: e.target.value })} />
                </Field>
              </div>
            </MoreOptions>
          )}

          <MoreOptions label="More options: the charger">
            <div className="veh-form__row">
              <NumField
                label="Home charger"
                value={d.homeChargerKw}
                onChange={(homeChargerKw) => set({ homeChargerKw })}
                after="kW"
                error={err('homeChargerKw')}
                hint="Most home chargers are 7.4 kW. Each car starts with this; change a car’s own figure in its details."
              />
              <NumField
                label="Lost while charging"
                value={d.chargingLossPercent}
                onChange={(chargingLossPercent) => set({ chargingLossPercent })}
                after="%"
                error={err('chargingLossPercent')}
                hint="Some electricity turns to heat on the way into the battery: about 10% is usual."
              />
            </div>
          </MoreOptions>

          {d.mode === 'agile' && (
            <>
              <Field label="Your region" error={err('agileRegion')} hint="Prices differ a little around the country. It is the area your electricity network covers.">
                <Select value={d.agileRegion} onChange={(e) => set({ agileRegion: e.target.value })}>
                  <option value="">Choose…</option>
                  {setup.regions.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {setup.mode === 'agile' && setup.agileRegion && (
                <div className="veh-agile">
                  {setup.agile.problem ? (
                    <p className="veh-note veh-note--warning">{setup.agile.problem}</p>
                  ) : (
                    <p className="veh-meta">{fetched ? `Prices fetched ${fetched}.` : 'Fetching prices…'} Tomorrow’s come out after 4pm each day.</p>
                  )}
                  <Button size="sm" icon={<RefreshCw size={16} />} loading={refresh.isPending} onClick={() => refresh.mutate(undefined, { onSuccess: (s) => toast(s.agile.problem ?? 'Prices are up to date', s.agile.problem ? 'error' : 'success'), onError: toastError })}>
                    Fetch again
                  </Button>
                </div>
              )}
            </>
          )}
        </Card>

        <Card className="veh-form">
          <div className="veh-cardhead">
            <h2>Reminders</h2>
          </div>
          <Switch
            checked={d.eveningNotify}
            onChange={(eveningNotify) => set({ eveningNotify })}
            label="Tell us the cheapest time each evening"
            description="A message to the grown-ups: “Plug in tonight. Cheapest: 01:30–05:00, about £2.10.” Nothing is sent when the car does not need charging."
          />
          {d.eveningNotify && (
            <Field label="Send it at" error={err('eveningNotifyTime')}>
              <TextInput type="time" value={d.eveningNotifyTime} onChange={(e) => set({ eveningNotifyTime: e.target.value })} />
            </Field>
          )}
          <Switch
            checked={d.lowBatteryNudge}
            onChange={(lowBatteryNudge) => set({ lowBatteryNudge })}
            label="Nudge us when the battery is low and the car is not plugged in"
            description="Needs the car linked through Home Assistant, so Homewick can see the battery by itself. At most once a day."
          />
          {d.lowBatteryNudge && <NumField label="Low means below" value={d.lowBatteryPercent} onChange={(lowBatteryPercent) => set({ lowBatteryPercent })} after="%" decimal={false} error={err('lowBatteryPercent')} />}
        </Card>

        <Card className="veh-form">
          <div className="veh-cardhead">
            <h2>Petrol and diesel</h2>
          </div>
          <p className="veh-footnote">Used to work out what a petrol or diesel car costs to run, and to compare cars on the “Next car” shortlist.</p>
          {setup.fuelFeed.enabled && (
            <div className="veh-fieldset">
              <SegmentedControl
                size="sm"
                options={[
                  { value: 'feed', label: 'Forecourt prices' },
                  { value: 'manual', label: 'Our own prices' },
                ]}
                value={d.fuelPriceMode}
                onChange={(fuelPriceMode) => set({ fuelPriceMode })}
              />
              <p className="veh-footnote">
                {d.fuelPriceMode === 'feed' ? 'The average price at filling stations near home, fetched once a day. Your own prices below are used whenever those are not available.' : 'Always use the prices below.'}
              </p>
            </div>
          )}
          <div className="veh-form__row">
            <NumField label="Petrol" value={d.petrolPence} onChange={(petrolPence) => set({ petrolPence })} after="p a litre" error={err('petrolPence')} hint={<FuelSource figure={setup.fuelPrices.petrol} />} />
            <NumField label="Diesel" value={d.dieselPence} onChange={(dieselPence) => set({ dieselPence })} after="p a litre" error={err('dieselPence')} hint={<FuelSource figure={setup.fuelPrices.diesel} />} />
          </div>
        </Card>

        <div className="veh-savebar">
          <Button variant="primary" type="submit" loading={save.isPending} disabled={!dirty && setup.ready}>
            Save
          </Button>
          {dirty && (
            <Button
              variant="ghost"
              onClick={() => {
                setDirty(false);
                setShowErrors(false);
              }}
            >
              Undo changes
            </Button>
          )}
        </div>
      </form>

      <div className="veh-col">
        {setup.ready && prices && pricesVary(prices) ? (
          <Card>
            <div className="veh-cardhead">
              <h2>The next 24 hours</h2>
            </div>
            <PriceChart slots={prices} />
            <p className="veh-footnote">Pence a unit, half hour by half hour.{prices.some((p) => p.estimated) ? ' Paler bars are stand-ins until the real prices are published.' : ''}</p>
          </Card>
        ) : (
          <Card>
            <div className="veh-cardhead">
              <h2>How Homewick uses this</h2>
            </div>
            <p className="veh-quiet">
              {setup.mode === 'agile'
                ? `Half-hourly prices are not in yet. ${setup.effectiveStandardRate !== null ? `Until they are, Homewick uses ${rate(setup.effectiveStandardRate)} a unit as a stand-in.` : 'Homewick will keep trying, and show the cheapest time to charge as soon as they arrive.'}`
                : setup.ready
                ? `Every charge is costed at ${setup.effectiveStandardRate !== null ? rate(setup.effectiveStandardRate) : 'your price'} a unit. If you move to a tariff with cheaper hours, change it here and Homewick will start finding the cheapest time to charge.`
                : 'Once Homewick knows what you pay, each car shows what a charge costs, what a mile costs, and — on a tariff with cheaper hours — the cheapest time to plug in tonight.'}
            </p>
          </Card>
        )}
        <p className="veh-footnote">
          Homewick assumes a {setup.homeChargerKw} kW home charger and that about {setup.chargingLossPercent}% of the electricity is lost on the way into the battery. Change either under “More options”, or for one car in its details.
        </p>
        {isAdmin && <FuelFeedCard setup={setup} />}
      </div>
    </div>
  );
}

/** Where a petrol or diesel price in use came from, and how fresh it is. */
function FuelSource({ figure }: { figure: FuelPriceFigure }) {
  const when = ago(figure.updatedAt);
  if (figure.source === 'feed') return <>In use: {rate(figure.pence)} from forecourt prices{when ? `, last updated ${when}` : ''}.</>;
  if (figure.source === 'default') return <>Homewick’s starting figure. Change it to what you pay.</>;
  return <>Your own figure{figure.updatedAt ? `, last changed ${longDate(figure.updatedAt.slice(0, 10))}` : ''}.</>;
}

/** Admins only: the optional forecourt price feeds. */
function FuelFeedCard({ setup }: { setup: ChargingSetup }) {
  const feed = setup.fuelFeed;
  const save = useAct(calls.saveFuelFeed);
  const refresh = useAct(calls.refreshFuelFeed);
  const [urls, setUrls] = useState(feed.urls.join('\n'));
  const [radius, setRadius] = useState(String(feed.radiusMiles));
  useEffect(() => {
    setUrls(feed.urls.join('\n'));
    setRadius(String(feed.radiusMiles));
  }, [feed.urls, feed.radiusMiles]);
  const list = urls
    .split(/\s+/)
    .map((u) => u.trim())
    .filter(Boolean);
  const radiusNum = parseNum(radius);
  const radiusBad = radiusNum === null || Number.isNaN(radiusNum) || !Number.isInteger(radiusNum) || radiusNum < 1 || radiusNum > 100;
  const store = (enabled: boolean) =>
    save.mutate(
      { enabled, urls: list, radiusMiles: radiusBad ? feed.radiusMiles : radiusNum! },
      { onSuccess: () => toast(enabled ? 'Saved. Fetching prices in the background.' : 'Forecourt prices are off', 'success'), onError: toastError },
    );
  const fetched = ago(feed.fetchedAt);
  const avg = feed.averages;
  return (
    <Card className="veh-form">
      <div className="veh-cardhead">
        <h2>Forecourt fuel prices</h2>
        <Pill tone="quiet">Admins only</Pill>
      </div>
      <p className="veh-footnote">
        Optional. Many fuel retailers publish their prices for every filling station. Homewick can fetch them once a day and use the average near home instead of a price typed in by hand.
      </p>
      {!feed.verified && <p className="veh-note">Not yet checked against the live price feeds. Check the figures look right before relying on them.</p>}
      <Switch checked={feed.enabled} onChange={(on) => store(on)} label="Fetch forecourt prices" description="Your own petrol and diesel prices stay as the fall-back." disabled={save.isPending} />
      <MoreOptions label="More options: the price feeds">
        <Field label="Feed addresses, one per line" hint="Each retailer’s published JSON file (https:// only). The list changes from time to time, so it is kept here rather than built in.">
          <TextArea rows={5} value={urls} onChange={(e) => setUrls(e.target.value)} placeholder="https://…/fuel_prices_data.json" />
        </Field>
        <NumField label="“Near home” means within" value={radius} onChange={setRadius} after="miles" decimal={false} error={radiusBad ? '1 to 100' : null} hint="Uses the home postcode in Settings. With too few stations nearby, the national average is used." />
        <div className="veh-savebar">
          <Button size="sm" variant="primary" loading={save.isPending} disabled={radiusBad} onClick={() => store(feed.enabled)}>
            Save feeds
          </Button>
        </div>
      </MoreOptions>
      {feed.enabled && (
        <div className="veh-agile">
          {feed.problem ? <p className="veh-note veh-note--warning">{feed.problem}</p> : null}
          <p className="veh-meta">
            {avg
              ? `Last fetched ${fetched ?? 'a while ago'}: petrol ${avg.petrol !== null ? rate(avg.petrol) : '—'}, diesel ${avg.diesel !== null ? rate(avg.diesel) : '—'}, from ${avg.stations.toLocaleString('en-GB')} stations ${avg.area === 'near-home' ? 'near home' : 'across the UK'}.`
              : feed.attemptedAt
                ? 'No prices yet.'
                : 'Not yet fetched.'}
            {feed.nextTryAt ? ` Homewick will try again ${new Date(feed.nextTryAt).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.` : ''}
          </p>
          <Button
            size="sm"
            icon={<RefreshCw size={16} />}
            loading={refresh.isPending}
            onClick={() => refresh.mutate(undefined, { onSuccess: (s) => toast(s.fuelFeed.problem ?? 'Prices are up to date', s.fuelFeed.problem ? 'error' : 'success'), onError: toastError })}
          >
            Fetch now
          </Button>
        </div>
      )}
    </Card>
  );
}

/** /vehicles/charging — what the household pays for electricity, and the charging reminders. */
export function ChargingSetupPage() {
  const query = useChargingSetup();
  return (
    <Page title="Electricity for charging" subtitle="One set-up for the whole household." className="veh">
      <BackLink />
      {query.isPending ? <LoadingBlock /> : query.isError ? <LoadError what="the electricity set-up" error={query.error} onRetry={() => void query.refetch()} /> : <SetupForm setup={query.data} />}
    </Page>
  );
}
