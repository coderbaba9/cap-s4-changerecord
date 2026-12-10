/* LOCAL TEST STUB ONLY - replace with: cds import API_CHANGERECORD.edmx --as cds */
@cds.external : true
service API_CHANGERECORD {
  @cds.external : true
  @cds.persistence.skip : true
  entity A_ChangeRecord {
    key ChangeRecordUUID : UUID;
    @sap.creatable : false @sap.updatable : false
    ChangeRecord : String(12);
    ChangeRecordType : String(4);
    ChangeRecordDescription : String(40);
    @sap.creatable : false @sap.updatable : false
    CreatedByUser : String(12);
  };
};
