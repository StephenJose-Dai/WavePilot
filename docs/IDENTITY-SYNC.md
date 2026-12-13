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
- No bulk database download, mirroring, public feed or local copy is implemented.
- The token is stored in the credentials table of the encrypted configuration database. Public caller lookups do not use it.

RadioID's current API policy permits normal lookup use, but commercial products, public-facing integrations, bulk use and redistribution may require approval. Do not ship a public or commercial integration until the applicable RadioID approval / arrangement is obtained. See <https://database.radioid.net/api/>.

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
