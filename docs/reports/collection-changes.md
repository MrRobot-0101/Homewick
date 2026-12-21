# Festive and bank holiday collection changes: what Homewick can and cannot do

Written 21 December 2026 for the 0.9.8 release. Plain words first, detail after.

## The short version

- A bank holiday on its own tells us nothing certain about a bin day. Councils differ, and many collect as normal. Homewick therefore **never moves a date because of a bank holiday**. It adds a short caution ("Boxing Day is a bank holiday. Councils often collect on a different day around bank holidays, so check the council's page.") and, for bins that come from a council connection, a link to the council's own page.
- Where a council publishes a **machine-readable, unambiguous notice** and Homewick has had a person review its format, Homewick applies it only when it clearly overrides the property schedule, says so in words, and keeps the original date visible. Wyre is the first.
- Where the notice and the property page cannot be reconciled, Homewick **changes nothing and warns**, with a link.
- No single method works for all 351 councils. Anything not reviewed gets the bank holiday caution only.

## The case that started this (20 December 2026)

Wyre's page for one property listed the blue bin and food caddy for Friday 25 December and the grey bin for Saturday 2 January. Wyre's public festive table says Friday 25th Dec changes to Thursday 24th Dec, and Friday 1st Jan changes to Saturday 2nd Jan. The property page had applied the second change but not the first, and Homewick showed exactly what the property page said. Homewick now reads the table and shows the blue bin and food caddy on Thursday 24 December, with the original date and the reason. (The table also has a typo, "Thursday 31st Jan" for 31 December; that row is dropped and counted, not guessed.)

## How councils publish changes

| Way | What it looks like | Can Homewick use it? |
| --- | --- | --- |
| Changes already folded into the per-property dates | The property lookup simply returns the new dates | Yes, with nothing to do. This is the best case, and why Homewick asks again every night. |
| A table on a public bin page | Wyre: "Normal Collection Day / Scheduled Day / Changes" | Yes, with a strict parser per council, reviewed by a person. |
| A news article or a separate "Christmas bin changes" page | Free text, sometimes images | No. Free text is not safe to turn into dates. Caution plus link only. |
| A PDF or image calendar, often per round or per postcode area | Needs the household's collection round | No, not reliably. Caution plus link only. |
| A tag on the bin, a leaflet, or nothing online | | No. |

Why no one method works for 351 councils: the three above differ in format, in whether a page needs a browser or a challenge check, in whether changes are per day, per round or per postcode, and in whether the property page is trustworthy at all. Several publish nothing in a form a program can read. A parser written for one site is wrong for the next, and a wrong guess about a bin day is worse than a caution.

## What was found on the seven hand-reviewed councils

Each public bin page was requested once, on 21 December 2026, as `Homewick (+https://homewick.app/) manual check`, with no address, postcode or form submitted. Nothing was worked around.

| Council | Result |
| --- | --- |
| Wyre | The public page `/bincollectionsearch` needs no address and carries the festive table in plain HTML (a copy was saved on 20 December). Parser built. |
| Blackpool | Not readable: the connection could not be made from the research environment. Nothing known about how it publishes changes. |
| Crawley | The portal front page (`my.crawley.gov.uk`) loaded but holds no bin information or notice; bins are behind a login-style portal. Not usable. |
| Gloucester | Bin-day form on a Granicus portal; it needs a browser session (cookies, scripts). No notice on the page. Not usable. |
| Tamworth (run by Lichfield) | The Lichfield bin dates page says some collection days change over Christmas and New Year, that a tag is left on affected bins, and that garden waste pauses (last collection week of 7 December 2026, back 25 January 2027). The detail is on a separate "Christmas bin collection changes" page, not fetched (one page per council was the limit). Free text, so caution plus link. |
| Fenland | Refused: a "Just a moment" challenge page (HTTP 403). Not worked around. Unknown. |
| Newark and Sherwood | The page is only a postcode/street search form. No notice on it. |

Conclusion: of seven reviewed councils, one (Wyre) publishes a table Homewick can read strictly today; one (Tamworth/Lichfield) publishes free text that can only be linked to; the others either show nothing public without an address, need a browser, or refused a plain request. This is a sample, not a survey of all 351.

## The rules Homewick follows

For a council-fed collection on property date D, when the council has a reviewed notice:

1. **Clear override.** The notice lists D as a normal day that moves to a different day R, and D is not itself the scheduled day of any other row. The collection is shown on R. The original date is kept, with an explanation ("Wyre's notice of changed collection days says collections due on Friday 25 December will be made on Thursday 24 December. Wyre's page for your address still shows the 25th.") and a link to the notice.
2. **Cannot be resolved.** D is both a normal day that moves and the scheduled day of another row (Thursday 24 December: already moved from Friday, or about to move to Wednesday?), or two rows disagree about D, or the notice is "unclear" (missing or changed header, too many unreadable rows) and D falls inside the period the page talks about. The date is **not** changed. The household sees "Wyre has published changes around these dates and Homewick can't tell which applies to you", with the link.
3. **Already adjusted.** A date that appears only as a scheduled day (Saturday 2 January) is left alone, with no warning.
4. **Fetch failed, or no table.** Nothing changes and nothing new is warned about. The last good notice is kept while any of its days is still ahead; an unclear or failed read never replaces it.
5. **A change the family made by hand always wins.** If a grown-up already moved or cancelled that collection, the notice is ignored for it.
6. **A bank holiday never moves anything** (it only adds the caution). If the saved GOV.UK bank holiday data is missing, or the household is outside the UK, nothing is said. The household's own region (England and Wales, Scotland, Northern Ireland) is used.
7. A notice move to a day that has already passed becomes a warning, not a move.

### How the Wyre table is read

Strictly. Cells are plain text; a row is trusted only if the normal day and the scheduled day each read as "Weekday 25th Dec", the weekday really belongs to that date in the inferred year, and the third column says the same thing ("Change to ..." must match the scheduled day; "No Change" must mean the same day). The year is not on the page: it is the one, within a year either side of today, whose weekday fits and whose date is within about 45 days of today. A row that fails is dropped and counted. If the header is not exactly the three expected columns, no row is readable, or more than a quarter of the rows fail, the notice is "unclear". A table about another time of year is ignored.

### Fetching

Only `https://www.wyre.gov.uk/bincollectionsearch` is ever requested (no address or identifier is sent; redirects are not followed). It is read through the same relay as the other council requests, at most once a day, alongside the nightly council refresh and when the council is first connected, with a 10 second timeout and a 1.5 MB cap. The demo household never makes the request. Logs carry only the kind of failure.

## Reminders

Reminders follow the date shown. If the notice is read before the reminder for the original day was due, the reminder for the original day disappears and a new one is set for the evening before the new day, and it says the council has moved the collection. If a reminder for the original day was **already sent** before the notice was read, Homewick cannot unsend it; the next reminder follows the new date, and if the evening before the new day has already passed, no late reminder is sent. Warnings from the council's notice are repeated in the reminder text. Ember's bin tool passes on the same notes word for word and is told never to describe a change that has no note.

## Adding another council

1. A public notice page whose URL contains no address, postcode or identifier.
2. A strict parser `(html, today) => ParsedNotice` in `server/src/modules/home/council/notices.ts`, with the same rules: verify the weekday against the date, drop and count rows that fail, call the whole notice unclear when the structure is not as expected.
3. A saved fixture reproducing the page's real structure (never a copy containing a household's details) and tests for good rows, a typo, a wrong header, a missing table and a year rollover.
4. One human look at the live page, and an entry in `NOTICE_SOURCES`.

Privacy: the notice is public and the same for everyone. Children and wall displays may see the shown date and the short explanation, as they already see the bin dates; the council address details stay adult-only. The council's own site needs no provider-registry entry, matching the existing council helper (these are requests for the household's own council).

## What is not done

- Only Wyre has a notice parser. Every other council gets the bank holiday caution only.
- Councils that fold changes into the property dates are handled by the nightly refresh, as before.
- The link for councils without a reviewed help page is the council's fixed lookup page from the list (sometimes a general home page).
