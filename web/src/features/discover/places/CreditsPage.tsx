import { Link } from 'react-router-dom';
import type { PlaceDataSource, PlaceDataSources } from '@homewick/shared';
import { LoadingBlock } from '../../../ui';
import { QueryError } from '../states';
import { usePlaceDataSources } from './data';

/** The Community Data License Agreement - Permissive, Version 2.0, in full: it is passed on with the data. */
export const CDLA_PERMISSIVE_2 = `Community Data License Agreement - Permissive - Version 2.0

This is the Community Data License Agreement - Permissive, Version 2.0 (the "agreement"). Data Provider(s) and Data Recipient(s) agree as follows:

1. Provision of the Data

1.1. A Data Recipient may use, modify, and share the Data made available by Data Provider(s) under this agreement if that Data Recipient follows the terms of this agreement.

1.2. This agreement does not impose any restriction on a Data Recipient's use, modification, or sharing of any portions of the Data that are in the public domain or that may be used, modified, or shared under any other legal exception or limitation.

2. Conditions for Sharing Data

2.1. A Data Recipient may share Data, with or without modifications, so long as the Data Recipient makes available the text of this agreement with the shared Data.

3. No Restrictions on Results

3.1. This agreement does not impose any restriction or obligations with respect to the use, modification, or sharing of Results.

4. No Warranty; Limitation of Liability

4.1. All Data Recipients receive the Data subject to the following terms:

THE DATA IS PROVIDED ON AN "AS IS" BASIS, WITHOUT REPRESENTATIONS, WARRANTIES OR CONDITIONS OF ANY KIND, EITHER EXPRESS OR IMPLIED INCLUDING, WITHOUT LIMITATION, ANY WARRANTIES OR CONDITIONS OF TITLE, NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.

NO DATA PROVIDER SHALL HAVE ANY LIABILITY FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING WITHOUT LIMITATION LOST PROFITS), HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE DATA OR RESULTS, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGES.

5. Definitions

5.1. "Data" means the material received by a Data Recipient under this agreement.

5.2. "Data Provider" means any person who is the source of Data provided under this agreement and in reliance on a Data Recipient's agreement to its terms.

5.3. "Data Recipient" means any person who receives Data directly or indirectly from a Data Provider and agrees to the terms of this agreement.

5.4. "Results" means any outcome obtained by computational analysis of Data, including for example machine learning models and models' insights.`;

const Out = ({ href, children }: { href: string; children: string }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">
    {children}
  </a>
);

const OGL = 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/';
const CDLA = 'https://cdla.dev/permissive-2-0/';
const CC0 = 'https://creativecommons.org/publicdomain/zero/1.0/';
const CC_BY = 'https://creativecommons.org/licenses/by/4.0/';

/** Discover → Where places come from: the credit and licence of every source this home holds information from. */
export function CreditsPage() {
  const q = usePlaceDataSources();
  return (
    <div className="dsc-tab places-credits">
      <h2 className="places-heading">Where places come from</h2>
      {q.data ? (
        <Credits held={q.data} />
      ) : q.isError ? (
        <QueryError title="Couldn't load the sources" error={q.error} onRetry={() => q.refetch()} retrying={q.isFetching} />
      ) : (
        <LoadingBlock label="Loading…" />
      )}
      <p>
        <Link className="dsc-textlink" to="/discover">
          Back to What’s On
        </Link>
      </p>
    </div>
  );
}

function Credits({ held }: { held: PlaceDataSources }) {
  const year = new Date().getFullYear();
  const from = (source: PlaceDataSource) => held.sources.includes(source);
  if (from('sample')) return <p>The places here are samples made up for the demo.</p>;
  if (!held.sources.length) return <p>Homewick isn’t holding any information about places from an outside source for your home at the moment.</p>;
  return (
    <>
      <p>
        Places near you, What’s On and Plan my day use open information. These are the sources your home has information from, or has switched on. Homewick shows each place’s own source on its
        card.
      </p>
      {held.catalogue && <p>Some of it comes through Homewick Cloud’s regional catalogue.</p>}

      {from('osm') && (
        <>
          <h3>OpenStreetMap</h3>
          <p>
            © OpenStreetMap contributors, <Out href="https://www.openstreetmap.org/copyright">Open Database Licence (ODbL)</Out>.
          </p>
        </>
      )}

      {from('os-greenspace') && (
        <>
          <h3>OS Open Greenspace</h3>
          <p>
            Contains OS data © Crown copyright and database right {year}, <Out href={OGL}>Open Government Licence v3.0</Out>.
          </p>
        </>
      )}

      {from('overture') && (
        <>
          <h3>Overture Maps Foundation</h3>
          <p>
            Overture Maps Foundation, overturemaps.org. Data from Meta, Uberall, PinMeTo and DAC under <Out href={CDLA}>CDLA-Permissive-2.0</Out> (the full text is below), and from
            AllThePlaces under <Out href={CC0}>CC0 1.0</Out>.
          </p>
          <p>
            Positions are checked against postcodes: contains OS data © Crown copyright and database right; contains Royal Mail data © Royal Mail copyright and database right; contains
            National Statistics data © Crown copyright and database right. <Out href={OGL}>Open Government Licence v3.0</Out>.
          </p>
        </>
      )}

      {from('openactive') && (
        <>
          <h3>Classes and sessions (OpenActive)</h3>
          <p>
            Published by leisure centres, councils and clubs as <Out href="https://openactive.io/">OpenActive</Out> data under <Out href={CC_BY}>CC BY 4.0</Out>, adapted by Homewick. Each
            class or session names its publisher.
          </p>
        </>
      )}

      {from('food-hygiene') && (
        <>
          <h3>Food hygiene ratings</h3>
          <p>
            <Out href="https://ratings.food.gov.uk/">Food Standards Agency</Out> (in Scotland, Food Standards Scotland), <Out href={OGL}>Open Government Licence v3.0</Out>.
          </p>
        </>
      )}

      {from('wikidata') && (
        <>
          <h3>Wikidata</h3>
          <p>
            Some descriptions: <Out href="https://www.wikidata.org/">Wikidata</Out> (<Out href={CC0}>CC0 1.0</Out>).
          </p>
        </>
      )}

      {from('datathistle') && (
        <>
          <h3>Data Thistle</h3>
          <p>
            Some events: <Out href="https://www.datathistle.com/">Data Thistle</Out>.
          </p>
        </>
      )}

      {from('overture') && (
        <>
          <h3>CDLA-Permissive-2.0 in full</h3>
          <pre className="places-licence" tabIndex={0}>
            {CDLA_PERMISSIVE_2}
          </pre>
        </>
      )}
    </>
  );
}
