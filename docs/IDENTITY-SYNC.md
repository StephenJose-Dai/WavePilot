# Registered Radio Identity Synchronization

## Data-source priority

1. **RadioID.net** is the primary source for the operator's registered callsign, DMR ID, name and registered QTH.
2. **BrandMeister** is a supplementary source for the BrandMeister account and, when the operator supplies a dedicated API key, the operator's hotspot profile and static/dynamic talkgroup subscriptions.
3. **Local operating-system APIs** supply device model, OS version, CPU architecture, RAM and storage information.
4. **Live GNSS / system location** remains separate from registered QTH. A GPS-derived current location must never overwrite the QTH stored in the registration database.

## First-run lookup

A new installation needs one lookup key: the operator's callsign or DMR ID. The app cannot infer which RadioID record belongs to the person using the device without at least one identity selector. After a successful exact match, the callsign and DMR ID fields become populated from the returned record, and the lookup key is kept locally so the app can re-check the registration on later launches.

The lookup is exact. If RadioID returns no exact match, WavePilot leaves the current profile unchanged and reports the failure; it must not choose a similar callsign or fabricate a record.

## RadioID.net API

- Endpoint: `GET https://database.radioid.net/api/dmr/user/`
- Query: exact `callsign` or exact `id`, first page only, maximum 10 records requested.
- Optional personal API token: `X-API-Token` request header.
- User-Agent identifies WavePilot and its project contact URL.
- Identity lookups request single records only. See "Offline callsign books" below for the optional full download.
- The token is stored in the credentials table of the encrypted configuration database. Public caller lookups do not use it.

RadioID's current API policy permits normal lookup use, but commercial products, public-facing integrations, bulk use and redistribution may require approval. Do not ship a public or commercial integration until the applicable RadioID approval / arrangement is obtained. See <https://database.radioid.net/api/>.

## Offline callsign books

- Sources: `https://radioid.net/static/user.csv` (DMR, also used for P25) and `nxdn.csv`, with `database.radioid.net/static/` as the alternate address. Built-in alternatives are the third-party DMR-Database mirror (`github.com/DMR-Database/dmr-database-appdata`, through jsDelivr or GitHub) and Pi-Star, whose list has no town. In automatic mode the next source is tried when one fails or is too slow. The operator can pick one source or enter another base URL that serves the same two files. The saved RadioID token is sent to RadioID hosts only.
- Nothing is downloaded until the operator presses an update button or turns on automatic updates under Server List → Database Update. The default is off. The interval is 1–720 hours or 1–90 days. The books are requested at most once a day, with ETag / Last-Modified when the server offers them, and automatic downloads are skipped on a cellular connection when the WebView reports the connection type.
- Update downloads connect directly by default. Server List → Update Proxy selects the system proxy or an HTTP, HTTPS, SOCKS5, SOCKS4a or SOCKS4 proxy for all update downloads. The proxy password is kept in the encrypted configuration store. A failing proxy is reported and never bypassed.
- The parsed book is stored in the `Callbook` folder of the local application data directory. It holds public registration data and is not encrypted. An invalid, truncated or much smaller download never replaces the current book.
- DMR, P25 and NXDN are matched by ID. YSF, FCS, M17 and D-STAR carry the callsign on air and are matched by callsign. For DMR, RadioID is still queried to confirm the local record.
- The app does not mirror or redistribute the books. The mirrors carry RadioID data and are not run by this project. RadioID's data policy applies. Confirm that this use is covered before a public or commercial release.
- HarmonyOS NEXT supports the server list part only.

## Access path of the current speaker

- While connected to a BrandMeister master, and only while a station is talking (plus about 20 seconds), WavePilot reads the public last-heard stream at `wss://api.brandmeister.network/lh/`. It matches source ID and talkgroup and shows the repeater or hotspot ID. The public record at `/v2/device/{id}` adds callsign, hardware and firmware.
- The stream covers the whole network and has no filter, so all matching happens locally. It is not opened when the WebView reports a cellular connection. The option is under Accounts and is on by default. No API key is sent.
- Other servers only offer the gateway field of the DMR frame. If it contains the receiver's own ID, the source is shown as not provided. Radio models and IP addresses are not part of the DMR protocol.

## BrandMeister API

- Account lookup: `GET https://api.brandmeister.network/v2/user/byCall/{callsign}`.
- Registered network devices: `GET https://api.brandmeister.network/v2/device/byCall?callsign={callsign}`; returned device QTH is displayed as BrandMeister device registration data and is never treated as the operator's current GPS location.
- Optional hotspot profile lookup: `GET https://api.brandmeister.network/v2/device/{dmr-id-plus-essid}/profile`.
- Only HTTP GET requests are made by this integration. No hotspot, talkgroup, repeater or account settings are changed.
- A dedicated BrandMeister API key may be supplied for the optional hotspot profile query. The SelfCare account password is never requested.
- Saving the key or using it for a manual lookup stores it in the encrypted configuration database. The UI displays only its saved status. Local deletion does not revoke the upstream key.

BrandMeister warns that API keys can grant access to account functions and should be handled carefully. Operators should create a dedicated key for WavePilot and revoke it if exposed. See <https://news.brandmeister.network/category/new-features/>.

## Data separation

- `Registered QTH` is the address/region in the registration source.
- `Current GPS QTH` is derived from the current device location and is session-only.
- Device details are read locally from the operating system and are not sent to RadioID or BrandMeister.
- No RadioID or BrandMeister credential is sent to a WavePilot developer-operated server; requests are made by the local app directly to the upstream service.
