/**
 * The website's pricing section, made from the shared contract so the website shows exactly the app's editions
 * and feature matrix (docs/licensing/website/; `npm run licence:website -w server` writes it, and a test fails
 * if the file and the code disagree). Publishing the website is a separate, approved step.
 */
import { EDITIONS, FEATURE_MATRIX, type MatrixRow } from '@homewick/shared';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const check = '<svg aria-hidden="true" class="icon"><use href="#i-check"></use></svg>';
const arrow = '<svg aria-hidden="true" class="icon"><use href="#i-arrow"></use></svg>';
const li = (t: string) => `<li>${check}${t}</li>`;
const cell = (v: boolean | string) => (v === true ? 'Included' : v === false ? '—' : esc(String(v)));
const AI_NOTE = new Set(['ember-chat', 'ember-external', 'ember-local', 'ember-tools']);

export function pricingSection(): string {
  const groups = [...new Set(FEATURE_MATRIX.map((r) => r.group))];
  const body = groups
    .map((g) => {
      const rows = FEATURE_MATRIX.filter((r) => r.group === g)
        .map((r: MatrixRow) => {
          const label = esc(r.label) + (AI_NOTE.has(r.id) ? '*' : '');
          return `<tr><th scope="row">${label}</th><td>${cell(r.free)}</td><td>${cell(r.plus)}</td><td>${r.plus === true ? 'Planned' : cell(r.plus)}</td></tr>`;
        })
        .join('\n');
      return `<tr class="compare-group"><th colspan="4" scope="colgroup">${esc(g)}</th></tr>\n${rows}`;
    })
    .join('\n');
  return `<section class="section pricing" id="pricing">
<div class="wrap">
<div class="section-head">
<div class="eyebrow">Flexible by design</div>
<h2>One household. Your choice.</h2>
<p class="lead">Start free and keep it free. Add everything with a one-off Plus licence, or try Plus free for 30 days on your own server.</p>
<p class="pricing-status">Free needs no account and no activation. Plus is activated once with a small licence file: there are no recurring online checks, and Homewick never contacts us to keep it working. Cloud is coming soon.</p>
</div>
<div class="plans">
<article class="plan">
<div class="plan-label">Self-hosted</div>
<h3>Free</h3>
<div class="price">£0 <small>/ forever</small></div>
<p>${esc(EDITIONS.free.summary.split('.')[0]!)}.</p>
<ul>
${li('No account needed, nothing to activate')}
${li('Calendar, lists, chores, meal planning &amp; recipes')}
${li('Pets, medication &amp; emergency information')}
${li('Location sharing, saved places &amp; member offers')}
${li('Unlimited members, all six themes &amp; one wall display')}
${li('Backups, export &amp; privacy controls')}
</ul>
<a class="button secondary" href="#deployment">Install Homewick${arrow}</a>
</article>
<article class="plan">
<div class="plan-label">Self-hosted</div>
<h3>Plus Trial</h3>
<div class="price">£0 <small>/ 30 days</small></div>
<p>Every Plus feature on your own server.</p>
<ul>
${li('All Plus features for 30 days')}
${li('Start it from Settings → Licence')}
${li('No payment details required')}
${li('Ends on its own; nothing is deleted')}
${li('Your Plus records stay readable and exportable')}
</ul>
<a class="button secondary" href="#plan-comparison">See what Plus adds${arrow}</a>
</article>
<article class="plan featured">
<div class="plan-label">Self-hosted</div>
<h3>Plus</h3>
<div class="price">£39.99 <small>/ one time</small></div>
<p>${esc(EDITIONS.plus.summary.split('.')[0]!)}.</p>
<ul>
${li('One-time licence activation')}
${li('No subscription, no recurring online checks')}
${li('Permanent, including future self-hosted features')}
${li('Unlimited wall displays &amp; scheduled layouts')}
${li('Imports, price feeds, integrations &amp; Ember AI with your own keys')}
</ul>
<a class="button primary" href="#plan-comparison">Compare features${arrow}</a>
</article>
<article class="plan">
<div class="plan-label">Managed · coming soon</div>
<h3>Cloud</h3>
<div class="price">£6.99 <small>/ household / mo</small></div>
<p>Everything in Plus, hosted for you.</p>
<ul>
${li('£69.99 per year alternative')}
${li('Managed hosting, updates &amp; backups')}
${li('All application features')}
${li('Proposed 10 GB storage')}
${li('Limited included AI allowance')}
</ul>
<span class="button secondary" aria-disabled="true">Coming soon</span>
</article>
</div>
<div class="comparison" id="plan-comparison">
<h3>Compare editions</h3>
<p class="compare-intro">The same list the app shows in Settings → Licence. Every Plus feature is included in the 30-day trial.</p>
<div aria-label="Edition comparison, scroll horizontally on smaller screens" class="compare-scroll" role="region" tabindex="0">
<table>
<thead>
<tr><th scope="col">Feature</th><th scope="col">Free</th><th scope="col">Plus</th><th scope="col">Cloud <small>(coming soon)</small></th></tr>
</thead>
<tbody>
${body}
<tr class="compare-group"><th colspan="4" scope="colgroup">Account and hosting</th></tr>
<tr><th scope="row">Account needed</th><td>No</td><td>No (one-time licence activation)</td><td>Planned</td></tr>
<tr><th scope="row">Recurring online licence checks</th><td>None</td><td>None</td><td>Planned</td></tr>
<tr><th scope="row">Managed hosting, updates &amp; backups</th><td>—</td><td>—</td><td>Planned</td></tr>
</tbody>
</table>
</div>
<p class="compare-foot">*Ember AI uses your own provider keys or local AI on your own hardware; any usage is billed by your chosen provider. Cloud prices, storage and AI allowance are proposed and Cloud is not yet available.</p>
</div>
<div class="notice">
<svg aria-hidden="true" class="icon"><use href="#i-shield"></use></svg>
<span><strong>Your data stays yours.</strong> Free never needs an account. A Plus licence is a small file you add once in Settings → Licence; it is checked on your own server, works offline and is never re-checked online. When a trial ends Free carries on, and Plus records stay readable and exportable. Self-hosting remains source-available under the <a href="https://www.elastic.co/licensing/elastic-license">Elastic License 2.0</a>. Hardware, electricity and third-party services may cost extra.</span>
</div>
</div>
</section>
`;
}
