using { API_CHANGERECORD as S4 } from './external/API_CHANGERECORD';

@path     : '/change-records'
@requires : 'authenticated-user'
service ChangeRecordService {

  // Your public entity: a projection on the remote S/4HANA entity set
  entity ChangeRecords as projection on S4.A_ChangeRecord;

}
