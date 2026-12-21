# Council address lists: what each council needs and what could feed an address picker

Generated 2026-12-21 from `uk-bin-collection` 0.173.9 (adapter source and `tests/input.json` read as text only; nothing was run and no council website was contacted). It contains no addresses.

The picker asks for a postcode, names the council (see `server/src/modules/home/council/lad.json`), and then, where a council hosts a postcode to address list, offers the addresses and fills in the identifier the helper consumes. This table says where that is possible.

## Categories

* **(a)** the helper takes the postcode and house name/number itself: the customer never needs an ID, and no list is needed.
* **(b)** the helper needs a true UPRN (or a council number) and the adapter source shows no council address list.
* **(c)** the adapter source shows a council-hosted postcode to address list over plain HTTPS (no browser) whose items carry the identifier the helper consumes. **(c)** = built (read closely, one resolver each); **(c?)** = the source points at one, but the flow is not plain or was not read closely: candidates, not built.
* **(d)** a browser is needed.
* **(e)** the customer pastes the address of the council's own bin page.

## Counts

| Category | Councils |
|---|---|
| (a) helper takes postcode + house itself | 74 |
| (b) needs a true UPRN / council number, no list in the source | 169 |
| (c) list in the source, resolver built (all switched off) | 6 |
| (c?) list suggested by the source, not built | 9 |
| (d) browser needed | 78 |
| (e) pasted page address | 15 |
| Total | 351 |

Wyre is counted in (b) because its adapter shows no list; its own web page does, and that list is the only one live-checked (2026-12-20), so it is the only picker switched on. Six lists in (c) were built from the adapter source and ship OFF (`liveCheckedOn: null`) until one consenting check is run against the council's site and the date recorded in `server/src/modules/home/council/resolvers/lists.ts`.

Unsure points: (a) is decided from the helper list having a postcode and house box, so a council whose source only partly honours the house number is still shown as (a). Browser councils (d) may also have a plain list that the source does not use. (b) means "the source shows none", not "the council has none".

## Councils

| Council | Id | The customer needs today | Cat. | Evidence and notes |
|---|---|---|---|---|
| Aberdeen City | `AberdeenCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Aberdeenshire | `AberdeenshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Adur | `AdurAndWorthingCouncils` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Amber Valley | `AmberValleyBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Angus | `AngusCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Antrim and Newtownabbey | `AntrimAndNewtonabbeyCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Ards and North Down | `ArdsAndNorthDownCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Argyll and Bute | `ArgyllandButeCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Armagh City, Banbridge and Craigavon | `ArmaghBanbridgeCraigavonCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Arun | `ArunCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Ashfield | `AshfieldDistrictCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Ashford | `AshfordBoroughCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Babergh | `BaberghDistrictCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Barking and Dagenham | `BarkingDagenham` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Barnet | `BarnetCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Barnsley | `BarnsleyMBCouncil` | Postcode + UPRN | b | Takes a postcode alongside the UPRN to check or fetch; the source shows no address list. |
| Basildon | `BasildonCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Basingstoke and Deane | `BasingstokeCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Bassetlaw | `BassetlawDistrictCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Bath and North East Somerset | `BathAndNorthEastSomersetCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Bedford | `BedfordBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Belfast | `BelfastCityCouncil` | Postcode + UPRN | b | Takes a postcode alongside the UPRN to check or fetch; the source shows no address list. |
| Bexley | `BexleyCouncil` | UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Birmingham | `BirminghamCityCouncil` | Postcode + UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Blaby | `BlabyDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Blackburn with Darwen | `BlackburnCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Blackpool | `BlackpoolCouncil` | Postcode, then a UPRN or a house number/name | a | Helper takes postcode + house number itself, or a UPRN. The customer never needs an ID if they use the house number. |
| Blaenau Gwent | `BlaenauGwentCountyBoroughCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Bolsover | `BolsoverCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Bolton | `BoltonCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Boston | `BostonBoroughCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Bournemouth, Christchurch and Poole | `BCPCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Bracknell Forest | `BracknellForestCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Bradford | `BradfordMDC` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Braintree | `BraintreeDistrictCouncil` | Postcode + UPRN | b | Takes a postcode alongside the UPRN to check or fetch; the source shows no address list. |
| Breckland | `BrecklandCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Brent | `BrentCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Bridgend County Borough | `BridgendCountyBoroughCouncil` | Postcode | a | Helper takes the postcode only (source may use the first property it finds: check the dates). |
| Brighton and Hove | `BrightonandHoveCityCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Broadland | `BroadlandDistrictCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Bromley | `BromleyBoroughCouncil` | A web address pasted from the council's own bin page | d | Adapter drives a browser (`web_driver` in the helper list). |
| Bromsgrove | `BromsgroveDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Broxbourne | `BroxbourneCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Broxtowe | `BroxtoweBoroughCouncil` | Postcode + a house number/name or a uprn | d | Adapter drives a browser (`web_driver` in the helper list). |
| Buckinghamshire | `BuckinghamshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Burnley | `BurnleyBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Bury | `BuryCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Caerphilly County Borough | `CaerphillyCountyBoroughCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Calderdale | `CalderdaleCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Cambridge | `CambridgeCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Camden | `LondonBoroughCamdenCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Cannock Chase | `CannockChaseDistrictCouncil` | Postcode + UPRN | b | Takes a postcode alongside the UPRN to check or fetch; the source shows no address list. |
| Canterbury | `CanterburyCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Cardiff | `CardiffCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Carmarthenshire | `CarmarthenshireCountyCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Castle Point | `CastlepointDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Central Bedfordshire | `BedfordshireCouncil` | Postcode + UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Ceredigion | `CeredigionCountyCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Charnwood | `CharnwoodBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Chelmsford | `ChelmsfordCityCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Cheltenham | `CheltenhamBoroughCouncil` | Postcode + UPRN | c? | Source shows a postcode lookup that yields a UPRN (host(s): `maps.cheltenham.gov.uk`, `www.cheltenham.gov.uk`), but the flow needs a session, a form post, a script call or was not read closely enough to be sure of the response. Not built. |
| Cherwell | `CherwellDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Cheshire East | `CheshireEastCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Cheshire West and Chester | `CheshireWestAndChesterCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Chesterfield | `ChesterfieldBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Chichester | `ChichesterDistrictCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Chorley | `ChorleyCouncil` | Postcode + UPRN | b | Takes a postcode alongside the UPRN to check or fetch; the source shows no address list. |
| City of Bristol | `BristolCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| City of Edinburgh | `EdinburghCityCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| City of Lincoln | `LincolnCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Clackmannanshire | `ClackmannanshireCouncil` | Postcode | a | Helper takes the postcode only (source may use the first property it finds: check the dates). |
| Colchester | `ColchesterCityCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Comhairle nan Eilean Siar | `CneSiarCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Conwy | `ConwyCountyBorough` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Cornwall | `CornwallCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Cotswold | `CotswoldDistrictCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| County Durham | `DurhamCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Coventry | `CoventryCityCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Crawley | `CrawleyBoroughCouncil` | UPRN and USRN (street number) | b | Needs UPRN and USRN; the source shows no council address list. |
| Croydon | `CroydonCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Cumberland | `CumberlandCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Dacorum | `DacorumBoroughCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Darlington Borough Council | `DarlingtonBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Dartford | `DartfordBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Denbighshire | `DenbighshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Derby | `DerbyCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Derbyshire Dales | `DerbyshireDalesDistrictCouncil` | Postcode + UPRN | b | Takes a postcode alongside the UPRN to check or fetch; the source shows no address list. |
| Doncaster | `DoncasterCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Dorset Council | `DorsetCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Dover | `DoverDistrictCouncil` | Postcode + UPRN | c | Built, switched off. `portal.waste.dover.gov.uk`; POST /api/getPropertySearch {councilId, searchQuery}; JSON {data:[{uprn, name, id}]}. |
| Dudley | `DudleyCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Dumfries and Galloway Council | `DumfriesandGallowayCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Dundee City | `DundeeCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Ealing | `LondonBoroughEaling` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Ealing (deprecated, use LondonBoroughEaling) | `EalingCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| East Ayrshire | `EastAyrshireCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| East Cambridgeshire | `EastCambridgeshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| East Devon | `EastDevonDC` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| East Dunbartonshire | `EastDunbartonshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| East Hampshire | `EastHampshireDC` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| East Herts Council | `EastHertsCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| East Lindsey | `EastLindseyDistrictCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| East Lothian | `EastLothianCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| East Renfrewshire | `EastRenfrewshireCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| East Riding of Yorkshire | `EastRidingCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| East Staffordshire | `EastStaffordshireBoroughCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| East Suffolk | `EastSuffolkCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Eastbourne | `EastbourneBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Eastleigh | `EastleighBoroughCouncil` | UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Eden District (Westmorland and Furness) | `EdenDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Elmbridge | `ElmbridgeBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Enfield | `EnfieldCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Environment First | `EnvironmentFirst` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Epping Forest | `EppingForestDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Epsom and Ewell | `EpsomandEwellBoroughCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Erewash | `ErewashBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Exeter | `ExeterCityCouncil` | UPRN | c? | Source shows a postcode lookup that yields a UPRN (host(s): `exeter.gov.uk`), but the flow needs a session, a form post, a script call or was not read closely enough to be sure of the response. Not built. The helper source also accepts postcode + house name/number; Homewick's list asks only for the UPRN today. |
| Falkirk | `FalkirkCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Fareham | `FarehamBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Fenland | `FenlandDistrictCouncil` | Fenland PremiseID | c | Built, switched off. `bins.azurewebsites.net`; GET /api/getaddress?postcode=; JSON array of {PremiseID, Address1, Address2, Street}; PremiseID is what the helper consumes. |
| Fermanagh and Omagh | `FermanaghOmaghDistrictCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Fife | `FifeCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Flintshire | `FlintshireCountyCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Folkestone and Hythe | `FolkestoneandHytheDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Forest of Dean | `ForestOfDeanDistrictCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Gateshead | `GatesheadCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Gedling | `GedlingBoroughCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Glasgow City | `GlasgowCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Gloucester | `GloucesterCityCouncil` | Postcode and UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Google Calendar (Public) | `GooglePublicCalendarCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Gosport Borough Council | `GosportBoroughCouncil` | Postcode | a | Helper takes the postcode only (source may use the first property it finds: check the dates). |
| Gravesham | `GraveshamBoroughCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Great Yarmouth | `GreatYarmouthBoroughCouncil` | Postcode + UPRN | c? | Source shows a postcode lookup that yields a UPRN (host(s): `myaccount.great-yarmouth.gov.uk`), but the flow needs a session, a form post, a script call or was not read closely enough to be sure of the response. Not built. |
| Greenwich | `RoyalBoroughofGreenwich` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Guildford | `GuildfordCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Gwynedd | `GwyneddCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Hackney | `HackneyCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Halton | `HaltonBoroughCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Hammersmith & Fulham | `LondonBoroughHammersmithandFulham` | Postcode | a | Helper takes the postcode only (source may use the first property it finds: check the dates). |
| Harborough | `HarboroughDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Haringey | `HaringeyCouncil` | Postcode + UPRN | c | Built, switched off. `wastecollections.haringey.gov.uk`; POST /api/getPropertySearch {councilId, searchQuery}; JSON {data:[{uprn, name, id}]}. |
| Harlow | `HarlowCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Harrogate | `HarrogateBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Harrow | `LondonBoroughHarrow` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Hart | `HartDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Hartlepool | `HartlepoolBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Hastings | `HastingsBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Havering | `LondonBoroughHavering` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Herefordshire | `HerefordshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Hertsmere | `HertsmereBoroughCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| High Peak | `HighPeakCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Highland | `HighlandCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Hillingdon | `Hillingdon` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Hinckley and Bosworth | `HinckleyandBosworthBoroughCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Horsham | `HorshamDistrictCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Hounslow | `LondonBoroughHounslow` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Huntingdonshire | `HuntingdonDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Hyndburn | `HyndburnBoroughCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Inverclyde | `InverclydeCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Ipswich | `IpswichBoroughCouncil` | House number/name | b | Takes a number in the house box (a street or house reference), no postcode; no council list shown in the source. |
| Isle of Anglesey | `IsleOfAngleseyCouncil` | UPRN | c? | Source shows a postcode lookup that yields a UPRN (host(s): `myaccount.anglesey.gov.wales`), but the flow needs a session, a form post, a script call or was not read closely enough to be sure of the response. Not built. The helper source also accepts postcode + house name/number; Homewick's list asks only for the UPRN today. |
| Isle of Wight | `IsleOfWightCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Islington | `IslingtonCouncil` | Postcode + UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Kings Lynn and West Norfolk | `KingsLynnandWestNorfolkBC` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Kingston upon Hull | `HullCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Kingston upon Thames | `KingstonUponThamesCouncil` | A web address pasted from the council's own bin page | d | Adapter drives a browser (`web_driver` in the helper list). |
| Kirklees | `KirkleesCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Knowsley | `KnowsleyMBCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Lambeth | `LondonBoroughLambeth` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Lancaster | `LancasterCityCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Leeds | `LeedsCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Leicester | `LeicesterCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Lewes | `LewesDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Lewisham | `LondonBoroughLewisham` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Lichfield | `LichfieldDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Lisburn and Castlereagh | `LisburnCastlereaghCityCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Liverpool | `LiverpoolCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Luton | `LutonBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Maidstone | `MaidstoneBoroughCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Maldon | `MaldonDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Malvern Hills | `MalvernHillsDC` | UPRN | c | Built, switched off. `swict.malvernhills.gov.uk`; GET /sw2AddressLookupWS/jaxrs/PostCode?pcode=…; JSON {jArray:[{UPRN, Address_Short}]}; the adapter turns TLS verification off. |
| Manchester | `ManchesterCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Mansfield | `MansfieldDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Medway | `MedwayCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Melton | `MeltonBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Merthyr Tydfil County Borough | `MerthyrTydfilCountyBoroughCouncil` | Postcode | a | Helper takes the postcode only (source may use the first property it finds: check the dates). |
| Merton | `MertonCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Mid and East Antrim | `MidAndEastAntrimBoroughCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Mid Devon | `MidDevonCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Mid Suffolk | `MidSuffolkDistrictCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Mid Sussex | `MidSussexDistrictCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Mid Ulster | `MidUlsterDistrictCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Middlesbrough | `MiddlesbroughCouncil` | House number/name | b | Takes a number in the house box (a street or house reference), no postcode; no council list shown in the source. |
| Midlothian | `MidlothianCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Milton Keynes | `MiltonKeynesCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Mole Valley | `MoleValleyDistrictCouncil` | Postcode + UPRN | c? | Source shows a postcode lookup that yields a UPRN (host(s): `myproperty.molevalley.gov.uk`), but the flow needs a session, a form post, a script call or was not read closely enough to be sure of the response. Not built. |
| Monmouthshire | `MonmouthshireCountyCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Moray | `MorayCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Neath Port Talbot | `NeathPortTalbotCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| New Forest | `NewForestCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Newark and Sherwood | `NewarkAndSherwoodDC` | Newark property ID (PID) | c | Built, switched off. `app.newark-sherwooddc.gov.uk`; GET /bincollection/ for the ASP.NET form tokens, then POST the postcode; HTML: links `collection.aspx?pid=<digits>`; the PID is what the helper consumes; the adapter turns TLS verification off. |
| Newcastle upon Tyne | `NewcastleCityCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Newcastle-under-Lyme | `NewcastleUnderLymeCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Newham | `NewhamCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Newport | `NewportCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| North Ayrshire | `NorthAyrshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| North Devon | `NorthDevonCountyCouncil` | Postcode + a house number/name or a uprn | d | Adapter drives a browser (`web_driver` in the helper list). |
| North East Derbyshire | `NorthEastDerbyshireDistrictCouncil` | House number/name | b | Takes a number in the house box (a street or house reference), no postcode; no council list shown in the source. |
| North East Lincolnshire | `NorthEastLincs` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| North Hertfordshire | `NorthHertfordshireDistrictCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| North Kesteven | `NorthKestevenDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| North Lanarkshire | `NorthLanarkshireCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| North Lincolnshire | `NorthLincolnshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| North Norfolk | `NorthNorfolkDistrictCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| North Northamptonshire | `NorthNorthamptonshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| North Somerset | `NorthSomersetCouncil` | Postcode + UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| North Tyneside | `NorthTynesideCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| North Warwickshire | `NorthWarwickshireBoroughCouncil` | UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| North West Leicestershire | `NorthWestLeicestershire` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| North Yorkshire | `NorthYorkshire` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Northumberland | `NorthumberlandCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Norwich | `NorwichCityCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Nottingham | `NottinghamCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Nuneaton and Bedworth | `NuneatonBedworthBoroughCouncil` | House number/name | b | Takes a number in the house box (a street or house reference), no postcode; no council list shown in the source. |
| Oadby and Wigston | `OadbyAndWigstonBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Oldham | `OldhamCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Orkney Islands | `OrkneyIslandsCouncil` | House number/name | b | Takes a number in the house box (a street or house reference), no postcode; no council list shown in the source. |
| Oxford | `OxfordCityCouncil` | Postcode + UPRN | b | Takes a postcode alongside the UPRN to check or fetch; the source shows no address list. |
| Pembrokeshire | `PembrokeshireCountyCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Perth and Kinross | `PerthAndKinrossCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Peterborough | `PeterboroughCityCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Plymouth | `PlymouthCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Portsmouth | `PortsmouthCityCouncil` | Postcode + UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Powys | `PowysCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Preston | `PrestonCityCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Reading | `ReadingBoroughCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Redbridge | `LondonBoroughRedbridge` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Redcar and Cleveland | `RedcarandClevelandCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Redditch | `RedditchBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Reigate and Banstead | `ReigateAndBansteadBoroughCouncil` | UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Renfrewshire | `RenfrewshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Rhondda Cynon Taff | `RhonddaCynonTaffCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Richmond upon Thames | `LondonBoroughOfRichmondUponThames` | Postcode + UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Rochdale | `RochdaleCouncil` | Postcode + UPRN | c? | Source shows a postcode lookup that yields a UPRN (host(s): `rochdale-self.achieveservice.com`), but the flow needs a session, a form post, a script call or was not read closely enough to be sure of the response. Not built. |
| Rochford | `RochfordCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Rother | `RotherDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Rotherham | `RotherhamCouncil` | Postcode | a | Helper takes the postcode only (source may use the first property it finds: check the dates). |
| Rugby | `RugbyBoroughCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Runnymede | `RunnymedeBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Rushcliffe | `RushcliffeBoroughCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Rushmoor | `RushmoorCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Salford | `SalfordCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Sandwell | `SandwellBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Scottish Borders | `ScottishBordersCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Sefton | `SeftonCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Sevenoaks | `SevenoaksDistrictCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Sheffield | `SheffieldCityCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Shetland Islands | `ShetlandIslandsCouncil` | Postcode | a | Helper takes the postcode only (source may use the first property it finds: check the dates). |
| Shropshire | `ShropshireCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Slough | `SloughBoroughCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Solihull | `SolihullCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Somerset | `SomersetCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| South Ayrshire | `SouthAyrshireCouncil` | Postcode + UPRN | c? | Source shows a postcode lookup that yields a UPRN (host(s): `www.sac-bins.co.uk`), but the flow needs a session, a form post, a script call or was not read closely enough to be sure of the response. Not built. |
| South Cambridgeshire | `SouthCambridgeshireCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| South Derbyshire | `SouthDerbyshireDistrictCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| South Gloucestershire | `SouthGloucestershireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| South Hams | `SouthHamsDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| South Holland | `SouthHollandDistrictCouncil` | Postcode + a house number/name or a uprn | d | Adapter drives a browser (`web_driver` in the helper list). |
| South Kesteven District Council | `SouthKestevenDistrictCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| South Lanarkshire | `SouthLanarkshireCouncil` | Postcode | a | Helper takes the postcode only (source may use the first property it finds: check the dates). |
| South Norfolk | `SouthNorfolkCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| South Oxfordshire | `SouthOxfordshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| South Ribble | `SouthRibbleCouncil` | Postcode + UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| South Staffordshire | `SouthStaffordshireDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| South Tyneside | `SouthTynesideCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Southampton | `SouthamptonCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Southend-on-Sea City | `SouthendOnSeaCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Southwark | `SouthwarkCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Spelthorne | `SpelthorneBoroughCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| St Albans | `StAlbansCityAndDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| St. Helens | `StHelensBC` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Stafford | `StaffordBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Staffordshire Moorlands | `StaffordshireMoorlandsDistrictCouncil` | Postcode + UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Stevenage | `StevenageBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Stirling | `StirlingCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Stockport | `StockportBoroughCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Stockton-on-Tees | `StocktonOnTeesCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Stoke-on-Trent | `StokeOnTrentCityCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Stratford-on-Avon | `StratfordUponAvonCouncil` | UPRN | c | Built, switched off. `api.stratford.gov.uk`; GET /v1/addresses/postcode/<postcode>; JSON {data:[{uprn, fullAddress}]}. |
| Stroud | `StroudDistrictCouncil` | Postcode + UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Sunderland | `SunderlandCityCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Surrey Heath | `SurreyHeathBoroughCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Sutton | `LondonBoroughSutton` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Swale | `SwaleBoroughCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Swansea | `SwanseaCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Swindon | `SwindonBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Tameside | `TamesideMBCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Tamworth Borough | `TamworthBoroughCouncil` | A 9-digit local property reference | b | Needs a 9-digit local reference (not a UPRN); no list in the source. It is read from the Lichfield District page address. |
| Tandridge | `TandridgeDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Teignbridge | `TeignbridgeCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Telford and Wrekin | `TelfordAndWrekinCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Tendring | `TendringDistrictCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Test Valley | `TestValleyBoroughCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Tewkesbury | `TewkesburyBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Thanet | `ThanetDistrictCouncil` | UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| The Vale of Glamorgan | `ValeofGlamorganCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Three Rivers | `ThreeRiversDistrictCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Thurrock | `ThurrockCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Tonbridge and Malling | `TonbridgeAndMallingBC` | Postcode + UPRN | b | Takes a postcode alongside the UPRN to check or fetch; the source shows no address list. |
| Torbay | `TorbayCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Torfaen | `TorfaenCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Torridge | `TorridgeDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Tower Hamlets | `TowerHamletsCouncil` | Postcode + UPRN | c? | Source shows a postcode lookup that yields a UPRN (host(s): see source), but the flow needs a session, a form post, a script call or was not read closely enough to be sure of the response. Not built. The helper source also accepts postcode + house name/number; Homewick's list asks only for the UPRN today. |
| Tunbridge Wells | `TunbridgeWellsCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Uttlesford | `UttlesfordDistrictCouncil` | Postcode + a house number/name or a uprn | d | Adapter drives a browser (`web_driver` in the helper list). |
| Vale of White Horse | `ValeofWhiteHorseCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Wakefield | `WakefieldCityCouncil` | A web address pasted from the council's own bin page | d | Adapter drives a browser (`web_driver` in the helper list). |
| Walsall | `WalsallCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Waltham Forest | `WalthamForest` | Postcode + a house number/name or a uprn | d | Adapter drives a browser (`web_driver` in the helper list). |
| Wandsworth | `WandsworthCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Warrington | `WarringtonBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Warwick | `WarwickDistrictCouncil` | A web address pasted from the council's own bin page | e | Helper takes the address of the council's own page; Homewick accepts it only on the council's own host. |
| Watford | `WatfordBoroughCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Waverley | `WaverleyBoroughCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Wealden | `WealdenDistrictCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Welwyn Hatfield | `WelhatCouncil` | Postcode + UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| West Berkshire | `WestBerkshireCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| West Devon | `WestDevonBoroughCouncil` | Postcode + a house number/name or a uprn | d | Adapter drives a browser (`web_driver` in the helper list). |
| West Dunbartonshire | `WestDunbartonshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| West Lancashire | `WestLancashireBoroughCouncil` | Postcode + UPRN | b | Takes a postcode alongside the UPRN to check or fetch; the source shows no address list. |
| West Lindsey | `WestLindseyDistrictCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| West Lothian | `WestLothianCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| West Northamptonshire | `WestNorthamptonshireCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| West Oxfordshire | `WestOxfordshireDistrictCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| West Suffolk | `WestSuffolkCouncil` | Postcode + UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Westminster City | `WestminsterCityCouncil` | UPRN | c? | Source shows a postcode lookup that yields a UPRN (host(s): `transact.westminster.gov.uk`, `nominatim.openstreetmap.org`), but the flow needs a session, a form post, a script call or was not read closely enough to be sure of the response. Not built. |
| Westmorland and Furness | `WestMorlandAndFurness` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Wigan | `WiganBoroughCouncil` | Postcode + UPRN | b | Takes a postcode alongside the UPRN to check or fetch; the source shows no address list. |
| Wiltshire | `WiltshireCouncil` | Postcode + UPRN | b | Takes a postcode alongside the UPRN to check or fetch; the source shows no address list. |
| Winchester | `WinchesterCityCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Windsor and Maidenhead | `WindsorAndMaidenheadCouncil` | UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Wirral | `WirralCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Woking | `WokingBoroughCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Wokingham | `WokinghamBoroughCouncil` | Postcode + house number/name | d | Adapter drives a browser (`web_driver` in the helper list). |
| Wolverhampton | `WolverhamptonCityCouncil` | Postcode + a house number/name or a uprn | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| Worcester | `WorcesterCityCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
| Wrexham | `WrexhamCountyBoroughCouncil` | Postcode + a house number/name or a uprn | d | Adapter drives a browser (`web_driver` in the helper list). |
| Wychavon | `WychavonDistrictCouncil` | Postcode + UPRN | d | Adapter drives a browser (`web_driver` in the helper list). |
| Wyre | `WyreCouncil` | UPRN | b | The adapter needs a UPRN and shows no list, but Wyre's own page has one (`www.wyre.gov.uk/singlepoint_ajax/<postcode>`, JSON `{uprn, label}`), live-checked 2026-12-20. Picker ON. |
| Wyre Forest | `WyreForestDistrictCouncil` | Postcode + house number/name | a | Helper takes the postcode and house name/number and finds the property itself; the customer never needs an ID. |
| York | `YorkCouncil` | UPRN | b | Helper needs a true UPRN (or the council's own number); the source shows no council address list. |
