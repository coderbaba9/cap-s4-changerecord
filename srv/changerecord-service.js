const cds = require('@sap/cds');
const LOG = cds.log('change-record');

module.exports = class ChangeRecordService extends cds.ApplicationService {
  async init() {
    const { ChangeRecords } = this.entities;

    // Connects to the remote service configured in package.json:
    // a local mock, or destination S4_CHANGERECORD in production.
    const s4 = await cds.connect.to('API_CHANGERECORD');

    // ---------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------

    // Field names flagged read-only in the S/4HANA metadata
    // (sap:creatable="false" / sap:updatable="false").
    const readOnly = (entity, flag) =>
      Object.values(entity.elements)
        .filter(el => !el.key && !el.isAssociation && el[flag] === false)
        .map(el => el.name);

    const notCreatable = readOnly(ChangeRecords, '@sap.creatable');
    const notUpdatable = readOnly(ChangeRecords, '@sap.updatable');

    // Pull status and message out of a failed S/4HANA call.
    const backendError = err => {
      const res = err.reason?.response ?? {};
      const body = res.data ?? res.body ?? {};
      return {
        status: res.status ?? err.statusCode ?? err.status ?? 502,
        message: body.error?.message?.value ?? body.error?.message ?? err.message
      };
    };

    // Send the CAP query to S/4HANA. CAP converts it to OData V2,
    // adds sap-client and the CSRF token, and maps the result back.
    const forward = async (req, headers) => {
      try {
        return await s4.send({ query: req.query, headers });
      } catch (err) {
        const { status, message } = backendError(err);
        LOG.error(`${req.event} ${req.target.name} failed`, status, message);
        return req.reject(status, `S/4HANA: ${message}`);
      }
    };

    // ---------------------------------------------------------------
    // Validation (runs before anything is sent to S/4HANA)
    // ---------------------------------------------------------------

    this.before('CREATE', ChangeRecords, req => {
      // S/4HANA generates the key; drop any key CAP or the client filled in.
      delete req.data.ChangeRecordUUID;
      notCreatable.forEach(f => delete req.data[f]);
      // Checked after the clean-up: CAP fills in the UUID key itself,
      // so an empty body would otherwise still look non-empty.
      if (Object.keys(req.data).length === 0) {
        return req.reject(400, 'Request body has no fields that S/4HANA accepts');
      }
    });

    this.before('UPDATE', ChangeRecords, req => {
      notUpdatable.forEach(f => delete req.data[f]);
    });

    // ---------------------------------------------------------------
    // CRUD: every operation is delegated to S/4HANA
    // ---------------------------------------------------------------

    // READ: lists, single records, $filter, $select, $orderby, $top, $skip, $count
    this.on('READ', ChangeRecords, req => forward(req));

    // CREATE: POST /ChangeRecords
    this.on('CREATE', ChangeRecords, req => forward(req));

    // UPDATE: PATCH /ChangeRecords(<key>). SAP Gateway asks for If-Match on writes.
    this.on('UPDATE', ChangeRecords, req => forward(req, { 'If-Match': '*' }));

    // DELETE: DELETE /ChangeRecords(<key>)
    this.on('DELETE', ChangeRecords, req => forward(req, { 'If-Match': '*' }));

    return super.init();
  }
};
