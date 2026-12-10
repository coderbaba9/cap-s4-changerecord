# CAP: Full CRUD on on-premise S/4HANA (A_CHANGERECORD)

A SAP CAP (Node.js) service on SAP BTP Cloud Foundry that reads, creates, updates and deletes **Change Records** in an **on-premise SAP S/4HANA** system through the standard OData V2 API `API_CHANGERECORD` (entity set `A_ChangeRecord`), reached through **SAP Cloud Connector**.

CAP copies nothing into its own database. It is a facade: clients call a clean OData V4 service, and every request goes to S/4HANA in real time. Authentication, validation, error mapping and the V4-to-V2 conversion live in one place.

![Architecture](docs/architecture.png)

The 12-slide summary is in [docs/carousel.pdf](docs/carousel.pdf).

## Quick start (no backend needed)

```bash
git clone https://github.com/coderbaba9/cap-s4-changerecord.git
cd cap-s4-changerecord
npm install
npx cds watch
```

`cds watch` mocks `API_CHANGERECORD` in an in-memory SQLite database, so all four operations work at once. Open `test/changerecord.http` in VS Code (REST Client extension) or SAP Business Application Studio and send the requests. Log in as `alice` with an empty password.

> **About `srv/external/API_CHANGERECORD.cds`:** the file in this repo is a **small test stub** with invented field names, so the project runs out of the box. Replace it with the model of your own system (Step 4). Delete `test/data/API_CHANGERECORD-A_ChangeRecord.csv` afterwards, or rewrite it with your real column names.

## Project structure

| Path | What it is |
| --- | --- |
| `srv/changerecord-service.cds` | The public service: `ChangeRecords` as a projection on `A_ChangeRecord` |
| `srv/changerecord-service.js` | CRUD handlers that forward to S/4HANA, validation, error mapping |
| `srv/external/API_CHANGERECORD.cds` | The remote model. Test stub here; replace with `cds import` output |
| `test/changerecord.http` | Requests for every operation |
| `test/data/*.csv` | Sample rows for mock mode |
| `package.json` | Remote service config: `odata-v2`, `csrf`, destination and path |
| `mta.yaml`, `xs-security.json`, `app/router` | Cloud Foundry deployment: XSUAA, Destination, Connectivity, approuter |

## How a request flows

1. A client calls `GET /change-records/ChangeRecords?$top=10` with a JWT.
2. CAP checks the JWT with XSUAA and runs the `before` handlers.
3. CAP turns the OData V4 query into an OData V2 URL and reads destination `S4_CHANGERECORD`.
4. For writes, CAP first fetches an `X-CSRF-Token` from S/4HANA and sends it along.
5. The call goes through the Connectivity proxy and the tunnel to Cloud Connector, which maps the virtual host to the real host.
6. SAP Gateway runs the API with the backend user's authorizations. CAP returns the result as OData V4 JSON.

## Prerequisites

| Area | What you need |
| --- | --- |
| S/4HANA | On-premise S/4HANA with SAP Gateway; someone who can activate services |
| S/4HANA user | `S_SERVICE` for `API_CHANGERECORD` plus Change Record business authorizations |
| Network | SAP Cloud Connector 2.x on a host that reaches S/4HANA |
| BTP | Cloud Foundry subaccount with Destination, Connectivity and XSUAA (`application`) entitlements |
| Tools | Node.js 20+, `@sap/cds-dk` 9, Cloud Foundry CLI with the MultiApps plugin, `mbt` |

## Step 1: Activate the API in S/4HANA

1. Run `/IWFND/MAINT_SERVICE`, click **Add Service**, system alias `LOCAL`, technical service name `API_CHANGERECORD`, **Get Services**, add it.
2. Check that its ICF node is active (green).
3. Test in `/IWFND/GW_CLIENT`: `GET /sap/opu/odata/sap/API_CHANGERECORD/$metadata`.
4. Save `https://<s4-host>:<port>/sap/opu/odata/sap/API_CHANGERECORD/$metadata?sap-client=<client>` as `API_CHANGERECORD.edmx`.
5. For the user BTP will use, create a PFCG role: **Menu > Authorization Default > TADIR Service**, add `R3TR IWSG API_CHANGERECORD_0001` (embedded Gateway: also `R3TR IWSV API_CHANGERECORD 0001`), plus the Change Record business authorizations. On a 403, run `SU53` as that user.

Whether DELETE is allowed depends on your release and the record's status. If the backend refuses it, this service passes the backend's message through.

## Step 2: Cloud Connector

**Cloud To On-Premise > Access Control**, new mapping:

| Field | Value |
| --- | --- |
| Back-end type / protocol | ABAP System / HTTPS |
| Internal host | e.g. `s4hprd.corp.local:44300` |
| Virtual host | e.g. `s4-onprem:443` |
| Principal type | None (Basic authentication) |
| Host in request header | Use Virtual Host |

Resource: URL path `/sap/opu/odata/sap/API_CHANGERECORD`, access policy **Path And All Sub-Paths**. Without sub-paths, `$metadata` and single records return 404.

## Step 3: BTP destination

| Field | Value |
| --- | --- |
| Name | `S4_CHANGERECORD` |
| Type | HTTP |
| URL | `http://s4-onprem:443` (virtual host, **http** on purpose) |
| Proxy type | OnPremise |
| Authentication | BasicAuthentication |
| Location ID | only if set in Cloud Connector |
| Additional property | `sap-client` = your client |

The tunnel is already encrypted, and Cloud Connector switches to HTTPS towards S/4HANA. `https://` here is a common cause of connection errors. The URL holds host and port only; the service path is in `package.json`.

## Step 4: Import your system's model

```bash
npx cds import API_CHANGERECORD.edmx --as cds --force
```

This overwrites the test stub in `srv/external/`. In the generated file, check three things:

1. **The key** (the code assumes `ChangeRecordUUID`; change that one line in `srv/changerecord-service.js` if yours differs).
2. **Mandatory fields** for create.
3. **Read-only fields** (`@sap.creatable : false`, `@sap.updatable : false`). The handlers strip them automatically.

The remote service config in `package.json`:

```json
"API_CHANGERECORD": {
  "kind": "odata-v2",
  "model": "srv/external/API_CHANGERECORD",
  "csrf": true,
  "csrfInBatch": true,
  "[production]": {
    "credentials": {
      "destination": "S4_CHANGERECORD",
      "path": "/sap/opu/odata/sap/API_CHANGERECORD"
    }
  }
}
```

`csrf: true` makes CAP fetch the `X-CSRF-Token` before writes; without it every write fails with 403.

## Step 5: The code

`srv/changerecord-service.cds`:

```cds
using { API_CHANGERECORD as S4 } from './external/API_CHANGERECORD';

@path     : '/change-records'
@requires : 'authenticated-user'
service ChangeRecordService {
  entity ChangeRecords as projection on S4.A_ChangeRecord;
}
```

`srv/changerecord-service.js` (core, see the file for the full version):

```js
const s4 = await cds.connect.to('API_CHANGERECORD');

const forward = async (req, headers) => {
  try {
    return await s4.send({ query: req.query, headers });
  } catch (err) {
    const { status, message } = backendError(err);
    return req.reject(status, `S/4HANA: ${message}`);
  }
};

this.on('READ',   ChangeRecords, req => forward(req));
this.on('CREATE', ChangeRecords, req => forward(req));
this.on('UPDATE', ChangeRecords, req => forward(req, { 'If-Match': '*' }));
this.on('DELETE', ChangeRecords, req => forward(req, { 'If-Match': '*' }));
```

- `req.query` is the client request as CQL. Because `ChangeRecords` is a projection, CAP rewrites it to `A_ChangeRecord` before sending, so one `forward` covers all four operations.
- `If-Match: *` skips SAP Gateway's optimistic-lock check. If your system answers 428 or 412, read the record first and send its real ETag.
- The `before` handlers drop the key and read-only fields on create and update, and reject a create body with nothing left to send.

## Step 6: Test locally

| Mode | Command | Backend |
| --- | --- | --- |
| Mock | `npx cds watch` | In-memory SQLite mock |
| Direct | `npx cds watch --profile direct` | Real S/4HANA, from the office network or VPN |

For direct mode, set the destination as an environment variable first (the SAP Cloud SDK reads it in place of the Destination service):

```powershell
$env:destinations = '[{"name":"S4_CHANGERECORD","url":"https://s4hprd.corp.local:44300","authentication":"BasicAuthentication","username":"<user>","password":"<password>","sapClient":"100"}]'
npx cds watch --profile direct
```

Never commit credentials. `.cdsrc-private.json` and `default-*.json` are already in `.gitignore`.

## Step 7: Deploy to Cloud Foundry

The deployment files are already in the repo (`cds add xsuaa,destination,connectivity,approuter,mta`).

```bash
mbt build
cf login -a https://api.cf.<region>.hana.ondemand.com
cf deploy mta_archives/cap-s4-changerecord_1.0.0.mtar
```

Then open `https://<approuter-url>/change-records/ChangeRecords?$top=5`, log in, and you see Change Records from S/4HANA. One response proves the whole chain. If the Connectivity service is not bound to the `-srv` module, CAP finds the destination but cannot open the tunnel.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| 403 CSRF on POST, PATCH, DELETE | `"csrf": true` in `package.json` |
| 401 from S/4HANA | User or password in the destination; test the user in the Gateway Client |
| 403 from S/4HANA | `S_SERVICE` or business authorization missing; check `SU53` |
| 404 Cloud Connector page | Resource path + **Path And All Sub-Paths** |
| "Could not establish tunnel", 502/503 | Cloud Connector connected? Location ID matches? Connectivity bound? |
| SSL error, connection reset | `http://` in the destination URL |
| 428 / 412 on PATCH | Send the real ETag as `If-Match` |
| Wrong client or no data | `sap-client` on the destination |
| `cds watch --profile direct` still mocks | Profile not active, or `destinations` variable not set in that terminal |

Debug from the backend outward: Gateway Client, Cloud Connector's availability check, the destination's **Check Connection**, then CAP.

## Test status

Run locally on CAP 9.9.4 in **mock mode** with the test stub model:

| Check | Result |
| --- | --- |
| READ list with `$count`, `$select` | 200 |
| READ one, `$filter` + `$orderby` | 200 |
| CREATE (client key and read-only field are dropped) | 201 |
| CREATE with empty body | 400 |
| UPDATE (read-only field is dropped) | 200 |
| DELETE, then READ the deleted key | 204, 404 |
| No login | 401 |
| `cds build --production` | builds |

**Not yet run against a real S/4HANA system.** Field names, DELETE support and the ETag behaviour depend on your release; check them with your own `$metadata` (Step 4).

## References

- [CAP: Consuming services](https://cap.cloud.sap/docs/guides/services/consuming-services)
- [CAP: Remote services in Node.js](https://cap.cloud.sap/docs/node.js/remote-services)
- [SAP Help: Cloud Connector](https://help.sap.com/docs/connectivity/sap-btp-connectivity-cf/cloud-connector)
- [SAP Business Accelerator Hub: S/4HANA APIs](https://api.sap.com/products/SAPS4HANA/apis/ODATA)

## Author

Vinay Singh, SAP BTP Architect. [LinkedIn](https://www.linkedin.com/in/sapvinaysingh)
