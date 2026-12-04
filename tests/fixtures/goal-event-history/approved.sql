PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE molis_storage_space (singleton INTEGER PRIMARY KEY CHECK(singleton=1), space_id TEXT NOT NULL, descriptor TEXT NOT NULL);
CREATE TABLE project_root (
      project_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );
INSERT INTO project_root VALUES('goalboard-v1-demo','2026-09-10T07:03:28.489Z');
CREATE TABLE library_artifacts (
    artifact_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
    owner_actor_id TEXT NOT NULL,
    producer_plugin_id TEXT NOT NULL,
    producer_binding_signature TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (artifact_id, project_id)
  );
CREATE TABLE library_artifact_versions (
    artifact_id TEXT NOT NULL REFERENCES library_artifacts(artifact_id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version > 0),
    artifact_type_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL CHECK (schema_version > 0),
    producer_plugin_version TEXT NOT NULL,
    content_kind TEXT NOT NULL CHECK (content_kind IN ('inline', 'reference')),
    payload_json TEXT,
    content_ref TEXT,
    content_digest TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    metadata_json TEXT NOT NULL DEFAULT '{}',
    scope TEXT NOT NULL CHECK (scope IN ('personal', 'team_project')),
    availability TEXT NOT NULL CHECK (availability IN ('available', 'unavailable')),
    unavailable_reason TEXT,
    lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN ('active', 'archived')),
    supersedes_version INTEGER,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    archived_at TEXT,
    archived_by TEXT,
    origin_json TEXT NOT NULL,
    title TEXT NOT NULL CHECK (length(title) > 0),
    media_type TEXT NOT NULL,
    trace_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (artifact_id, version),
    FOREIGN KEY (artifact_id, supersedes_version)
      REFERENCES library_artifact_versions(artifact_id, version),
    CHECK (
      (content_kind = 'inline' AND payload_json IS NOT NULL AND content_ref IS NULL)
      OR (content_kind = 'reference' AND payload_json IS NULL AND content_ref IS NOT NULL)
    )
  );
CREATE TABLE process_items (
    artifact_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
    owner_actor_id TEXT NOT NULL,
    producer_plugin_id TEXT NOT NULL,
    producer_binding_signature TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (artifact_id, project_id)
  );
CREATE TABLE process_item_versions (
    artifact_id TEXT NOT NULL REFERENCES process_items(artifact_id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version > 0),
    artifact_type_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL CHECK (schema_version > 0),
    producer_plugin_version TEXT NOT NULL,
    content_kind TEXT NOT NULL CHECK (content_kind IN ('inline', 'reference')),
    payload_json TEXT,
    content_ref TEXT,
    content_digest TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    metadata_json TEXT NOT NULL DEFAULT '{}',
    scope TEXT NOT NULL CHECK (scope IN ('personal', 'team_project')),
    availability TEXT NOT NULL CHECK (availability IN ('available', 'unavailable')),
    unavailable_reason TEXT,
    lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN ('active', 'archived')),
    supersedes_version INTEGER,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    archived_at TEXT,
    archived_by TEXT,
    PRIMARY KEY (artifact_id, version),
    FOREIGN KEY (artifact_id, supersedes_version)
      REFERENCES process_item_versions(artifact_id, version),
    CHECK (
      (content_kind = 'inline' AND payload_json IS NOT NULL AND content_ref IS NULL)
      OR (content_kind = 'reference' AND payload_json IS NULL AND content_ref IS NOT NULL)
    )
  );
CREATE TABLE idempotency_records (
          project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL,
          operation TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_hash TEXT NOT NULL,
          outcome_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (project_id, actor_id, operation, idempotency_key)
        );
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-dependency-desktop','c9c2312048bd48ea14ed96929703343234592cad72dfcab1890e57a28e8c5442','{"relation_id":"relation-5e6401d7-b1dc-4a94-8c53-f04539921f6a","observed_event_cursor":29}','2026-09-10T07:03:28.530Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-dependency-docs','7130416bf9475ebe006b6a08de7bf332cbb74fabfb4fffa75a49771f38bc5b70','{"relation_id":"relation-26184b19-74b6-4509-a239-b2c3d9ef3b67","observed_event_cursor":31}','2026-09-10T07:03:28.530Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-dependency-graph','a54fcefe992827478644cf65d7b0f4e12bcf8aee3d3c75e284138aa3c39f8300','{"relation_id":"relation-6b87504f-8ad9-49a9-acc4-4d75f39eea1d","observed_event_cursor":28}','2026-09-10T07:03:28.529Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-dependency-interfaces','4212417003556279a15467e2beb05fedf495746c75c696da34f07de90e651303','{"relation_id":"relation-3db70bd7-947c-44d4-b92f-7c794331177d","observed_event_cursor":26}','2026-09-10T07:03:28.528Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-dependency-onboarding','3e8414f6e7fd92b35a9c7937511a5a8c469503218711a28db6b4d551007502cf','{"relation_id":"relation-341fe1f6-94a5-4b9d-96d8-1481878e7570","observed_event_cursor":30}','2026-09-10T07:03:28.530Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-dependency-web','215aa0fb7f5fb5fe4cae3afdbfd6b063ea4fc7cf9cd1edf2732bf6c64be46509','{"relation_id":"relation-a2944b01-48f2-43a4-8215-bb3d5165fec8","observed_event_cursor":27}','2026-09-10T07:03:28.529Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-part-ADOPTION','8c4c953cbbc131dd0107694b8bc264106228d57464282ad08412d37cae240fbc','{"relation_id":"relation-4814cf00-c15c-4d86-b625-15f7c60df9b7","observed_event_cursor":17}','2026-09-10T07:03:28.513Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-part-CORE','0d6f6c328d7f3070e0cc0641e9927279a8cd34565edc3ff5f0d0368ca54299f3','{"relation_id":"relation-9410d190-8f63-466a-8797-14efb68c326d","observed_event_cursor":18}','2026-09-10T07:03:28.514Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-part-DESKTOP','44ec270574fa0799cbb675c9fa729f770bd45ebf9cca33d639266580b66a370a','{"relation_id":"relation-f5af7868-c03c-4486-975b-01f92da14355","observed_event_cursor":22}','2026-09-10T07:03:28.526Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-part-DOCS','edebf6641ea067e7c1ffac4e7e424127a0e85c0efd82920b6b4b595c2d131424','{"relation_id":"relation-fd86817a-3c4e-41b0-8311-a2c55b7daaed","observed_event_cursor":25}','2026-09-10T07:03:28.528Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-part-GRAPH','26812e7c892d637e16c8f6408364118c594f48da3efb1f8e3d471d633eb7c74f','{"relation_id":"relation-730b96da-261b-4736-9788-7f8f89edcf64","observed_event_cursor":21}','2026-09-10T07:03:28.525Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-part-INTERFACES','77f9377cf3bd2c7fe3c310ae04baa77d2a69d91e7378288bbb5d29cb67ad5de8','{"relation_id":"relation-e744e983-eef6-4ea8-ad99-96cd1b73b248","observed_event_cursor":19}','2026-09-10T07:03:28.515Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-part-ONBOARDING','21fa6f6da09772a17e97aff9ec22ec5685353373dec53a92ed3f47defbbbb06f','{"relation_id":"relation-e62c0749-b7fe-4bd9-9669-e0063c9b289d","observed_event_cursor":24}','2026-09-10T07:03:28.527Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-part-PLATFORM','6482c3a8d0633f75f1cda11eeefc3dd7ca543d0d43f9eca0eb3a38ba4a3b3eba','{"relation_id":"relation-46303826-25b2-4b8e-ad5e-b76617d90fc9","observed_event_cursor":15}','2026-09-10T07:03:28.510Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-part-RELEASE','a1042b41785a71853c0b2adc1994d358331d682ccb75ac09024fbaeab05920f2','{"relation_id":"relation-ecd7a888-4fdb-4ff5-8aeb-22b195aa8a45","observed_event_cursor":23}','2026-09-10T07:03:28.527Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-part-WEB','1e3ff6a45cb626f0025e9d77216a8e89a046d9316f91aba036ab8c1d3317f13a','{"relation_id":"relation-8217b2ac-8515-4f15-82de-c772e6c97a23","observed_event_cursor":20}','2026-09-10T07:03:28.524Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_relation','demo-part-WORKSPACE','c82e6659f90d83cf44078a6802429aab882e5248f7fb69d6deaae3603242a0cd','{"relation_id":"relation-d0cedc75-3cc4-4977-a253-247efa2b82fb","observed_event_cursor":16}','2026-09-10T07:03:28.512Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','add_risk','demo-risk-first-restart','a5c777c15939f4df3d9150c8d8a736c4b9dc25aaaca03a59196ed1ecece1ca62','{"risk":{"risk_id":"RISK-FIRST-RESTART","project_id":"goalboard-v1-demo","description":"用户接入 Runtime 后没有新开会话，误以为安装失败","probability":"medium","impact":"用户看不到 Molis Work 工具，无法开始第一次使用","affected_surfaces":["首次安装","Runtime 接入"],"trigger":"用户继续使用接入前已经打开的会话","treatment":"mitigate","treatment_plan":"","blocking_mode":"none","revisit_condition":"安装结果和接入预览都清楚说明新开会话的原因和下一步","owner":"产品体验","state":"open","resolution_basis":null,"created_at":"2026-09-10T07:03:28.532Z","updated_at":"2026-09-10T07:03:28.532Z"},"transitions":[{"goal_id":"RELEASE","previous_action_token":"015c71bbe8e02f95e8983236eca05686","projection":{"goal_id":"RELEASE","contract_revision":1,"progress":"not_started","primary_action":{"action_id":"action-a8122f09c3549b87ffe37f55","actor":"runtime","kind":"clarify","status":"ready","target_type":"goal","target_id":"RELEASE","reasons":[]},"actions":[{"action_id":"action-a8122f09c3549b87ffe37f55","actor":"runtime","kind":"clarify","status":"ready","target_type":"goal","target_id":"RELEASE","reasons":[]}],"action_token":"015c71bbe8e02f95e8983236eca05686","display_status":"continue"},"affected_goals":[{"goal_id":"RELEASE","contract_revision":1,"progress":"not_started","primary_action":{"action_id":"action-a8122f09c3549b87ffe37f55","actor":"runtime","kind":"clarify","status":"ready","target_type":"goal","target_id":"RELEASE","reasons":[]},"action_token":"015c71bbe8e02f95e8983236eca05686","display_status":"continue"}],"summary":"已记录风险，不新增用户待办","observed_event_cursor":32}],"observed_event_cursor":32}','2026-09-10T07:03:28.532Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','demo-user','initialize_board','demo-board','44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a','{"project_id":"goalboard-v1-demo","observed_event_cursor":1}','2026-09-10T07:03:28.489Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','existing-runtime','submit_goal_event_closure','approved-still-blocked-by-risk','d7b4fc0c718e4590dfda9185ee19a2ba7bafeb0473f0133f3965121dea319629','{"event_id":"gevt-5927be9a-4053-479e-b471-66b9cd948102","observed_event_cursor":52,"recorded":true,"completion_applied":false,"work_status":"open","unmet_reasons":[{"code":"event_closure.blocking_risk","message":"未解决的完成风险：交付输入尚有缺口"}],"closure":{"closure_id":"gclo-3e70fd53-50ac-45e8-b8ca-9d5060ed4954","event_id":"gevt-5927be9a-4053-479e-b471-66b9cd948102","kind":"complete","result":"实际结果可读","reason":"保留真实人工批准，核对剩余风险","recorded":true,"completion_applied":false,"expected_config_version":1,"expected_agreement_version":1,"config_version":1,"agreement_version":1,"unmet_reasons":[{"code":"event_closure.blocking_risk","message":"未解决的完成风险：交付输入尚有缺口"}],"superseded":false,"superseded_reason":null,"recorded_at":"2026-09-10T08:10:41.753Z"}}','2026-09-10T08:10:41.753Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','existing-user','record_goal_user_decision','approved-policy-before-migration','1acadeefc733972f0eb553106ceea508a907f9d2c506d3d31956d5c438896f0d','{"event_id":"gevt-f4b4a960-29b4-4e3b-861c-53a8c6501a7b","observed_event_cursor":51,"recorded":true,"decision":{"decision_id":"gdec-10ae30b3-8436-48de-97a4-2b547845901b","governance_decision_id":"gedec-97ffa149-4a53-4ae0-b46d-be5d90c43685","request_id":null,"selected_option_id":null,"conclusion":"我已经核对本 Goal 的当前交付，同意满足人工验收责任；剩余输入遗漏修复后可以完成","accepts_requirements":false,"effects":[{"kind":"authorize_action","action":"complete"}],"scope":{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"},"commitment":{"outcome":"真实结果继续有效","requirements":[{"requirement_id":"MIXED-C1","statement":"结果确实可读","human_decision_required":false,"bound_type_ids":[]},{"requirement_id":"imported-policy:MIXED-OWNER","statement":"本项目完成必须由用户验收","human_decision_required":true,"bound_type_ids":[]}]},"authorized_change":null,"config_version":1,"agreement_version":1,"actor_id":"existing-user","authority_source":"web","recorded_at":"2026-09-10T08:10:41.750Z"}}','2026-09-10T08:10:41.750Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','mixed-runtime','configure_goal_events','mixed-configure','f29cb7d226a3f3764c3fa9d7ab4f7f2fcbe7cade28de45c36a7931cec4d39111','{"config":{"project_id":"goalboard-v1-demo","goal_id":"MIXED-OWNER","version":1,"types":[{"type_id":"check","version":1,"name":"实际核对","purpose":"保留真实支持","source":{"kind":"local","label":"当前 Goal 局部定义"},"fields":[{"field_id":"result","name":"结果","purpose":"核对结果","format":"text","required":true,"source":{"kind":"local"}}]}],"adopted_planning":[],"requirement_bindings":[],"updated_at":"2026-09-10T07:29:38.102Z","updated_by":"mixed-runtime"},"event_id":"gevt-a47aa75e-722e-41ac-8896-e59373c12681","observed_event_cursor":48}','2026-09-10T07:29:38.102Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','mixed-runtime','configure_goal_events_request','mixed-configure','5acad0863241b6f6a93186b5e2671e5673fb70ddfa30b7be7c29e157c522cac6','{"config":{"project_id":"goalboard-v1-demo","goal_id":"MIXED-OWNER","version":1,"types":[{"type_id":"check","version":1,"name":"实际核对","purpose":"保留真实支持","source":{"kind":"local","label":"当前 Goal 局部定义"},"fields":[{"field_id":"result","name":"结果","purpose":"核对结果","format":"text","required":true,"source":{"kind":"local"}}]}],"adopted_planning":[],"requirement_bindings":[],"updated_at":"2026-09-10T07:29:38.102Z","updated_by":"mixed-runtime"},"event_id":"gevt-a47aa75e-722e-41ac-8896-e59373c12681","observed_event_cursor":48}','2026-09-10T07:29:38.103Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','mixed-runtime','report_goal_events','mixed-report','9d5df42b0b3763b0ff9570c87fe1556ac8de5f839ec4ab927141b0c935969795','{"events":[{"event_id":"gevt-75b666e9-56d7-4929-b6d0-7474b5937be3","project_id":"goalboard-v1-demo","goal_id":"MIXED-OWNER","title":"结果核对","actor_id":"mixed-runtime","actor_kind":"runtime","received_at":"2026-09-10T07:29:38.103Z","journal_seq":49,"config_version":1,"kind":"report","type":{"type_id":"check","version":1,"name":"实际核对","purpose":"保留真实支持","source":{"kind":"local","label":"当前 Goal 局部定义"},"fields":[{"field_id":"result","name":"结果","purpose":"核对结果","format":"text","required":true,"source":{"kind":"local"}}]},"payload":{"result":"真实结果可以打开"},"judgments":[{"requirement_id":"MIXED-C1","verdict":"supports"}]}],"observed_event_cursor":49}','2026-09-10T07:29:38.103Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','runtime-core','claim_goal','demo-core-claim','f3f50cb4ff6f2131a98ef644fb4ecc7d3e970e6b38b2865275e8d82c78fb8122','{"allowed":true,"observed_event_cursor":33,"reasons":[],"claim":{"claim_id":"claim-dc5985a4-4a90-4aaa-880a-28f896f96e14","project_id":"goalboard-v1-demo","goal_id":"CORE","actor_id":"runtime-core","role":"executor","contract_revision":1,"action_kind":"execute","action_target_id":"CORE","state":"active","capabilities":[],"goal_mode_attestation":false,"resolved_policy":{"goal_mode":"preferred","required_capabilities":[],"self_verification":true,"cross_reviewers":0,"adversarial_reviewers":0,"human_approval":false,"max_lease_seconds":1800},"claimed_at":"2026-09-10T07:03:28.540Z","expires_at":"2026-09-10T07:33:28.540Z","renewed_at":null,"released_at":null,"release_reason":null},"replayed":false}','2026-09-10T07:03:28.539Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','runtime-core','evaluate_leaf_completion','demo-core-complete','411b89fc57c66098a0d9a68d7e3c492c9933e671c0480e30cfe1a84e15237d03','{"satisfied":true,"reasons":[],"observed_event_cursor":40}','2026-09-10T07:03:28.553Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','runtime-core','report_run','demo-core-run-complete','8e32de79bb818f1cf49734120236be23e1c4335f5246e6867de9411db905890a','{"run":{"run_id":"run-45ec1136-7bbf-4740-9e6b-1689e672c7af","project_id":"goalboard-v1-demo","goal_id":"CORE","claim_id":"claim-dc5985a4-4a90-4aaa-880a-28f896f96e14","actor_id":"runtime-core","role":"executor","state":"completed","block_reason":null,"output_refs":["tests/v1.test.ts"],"discovery_refs":[],"started_at":"2026-09-10T07:03:28.541Z","ended_at":"2026-09-10T07:03:28.543Z"},"observed_event_cursor":36,"transition":{"goal_id":"CORE","previous_action_token":"6bb6bf58c8d6e46dead0b1444437cd55","projection":{"goal_id":"CORE","contract_revision":1,"progress":"work_recorded","primary_action":{"action_id":"action-77c1abae7519eaaebb327691","actor":"runtime","kind":"submit_evidence","status":"active","target_type":"run","target_id":"run-45ec1136-7bbf-4740-9e6b-1689e672c7af","reasons":[{"code":"action.evidence_incomplete","severity":"warning","subject_type":"run","subject_id":"run-45ec1136-7bbf-4740-9e6b-1689e672c7af","message":"执行已经完成，还需要补齐完成依据","remediation":"提交当前 Contract revision 所需的最后一条 Evidence 后会自动释放工作。"}]},"actions":[{"action_id":"action-77c1abae7519eaaebb327691","actor":"runtime","kind":"submit_evidence","status":"active","target_type":"run","target_id":"run-45ec1136-7bbf-4740-9e6b-1689e672c7af","reasons":[{"code":"action.evidence_incomplete","severity":"warning","subject_type":"run","subject_id":"run-45ec1136-7bbf-4740-9e6b-1689e672c7af","message":"执行已经完成，还需要补齐完成依据","remediation":"提交当前 Contract revision 所需的最后一条 Evidence 后会自动释放工作。"}]}],"action_token":"2e51258038925f4e17921c9b7541f5c9","display_status":"in_progress"},"affected_goals":[{"goal_id":"CORE","contract_revision":1,"progress":"work_recorded","primary_action":{"action_id":"action-77c1abae7519eaaebb327691","actor":"runtime","kind":"submit_evidence","status":"active","target_type":"run","target_id":"run-45ec1136-7bbf-4740-9e6b-1689e672c7af","reasons":[{"code":"action.evidence_incomplete","severity":"warning","subject_type":"run","subject_id":"run-45ec1136-7bbf-4740-9e6b-1689e672c7af","message":"执行已经完成，还需要补齐完成依据","remediation":"提交当前 Contract revision 所需的最后一条 Evidence 后会自动释放工作。"}]},"action_token":"2e51258038925f4e17921c9b7541f5c9","display_status":"in_progress"}],"summary":"已记录本阶段产物","observed_event_cursor":36}}','2026-09-10T07:03:28.542Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','runtime-core','start_run','demo-core-run','516fe370819c54c411c7adb73b7160988dad03999d738f2297741bd203d775cf','{"run":{"run_id":"run-45ec1136-7bbf-4740-9e6b-1689e672c7af","project_id":"goalboard-v1-demo","goal_id":"CORE","claim_id":"claim-dc5985a4-4a90-4aaa-880a-28f896f96e14","actor_id":"runtime-core","role":"executor","state":"started","block_reason":null,"output_refs":[],"discovery_refs":[],"started_at":"2026-09-10T07:03:28.541Z","ended_at":null},"observed_event_cursor":35}','2026-09-10T07:03:28.541Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','runtime-core','submit_evidence','demo-core-evidence','9f1efd1614152da15ae8d38183471667ebde917406f48b21bc6084cf4100d86f','{"evidence":{"evidence_id":"evidence-3aaba898-2eb4-4565-acbb-13cccced105f","project_id":"goalboard-v1-demo","goal_id":"CORE","contract_revision":1,"criterion_ids":["CORE-C1"],"producer_actor_id":"runtime-core","run_id":"run-45ec1136-7bbf-4740-9e6b-1689e672c7af","review_id":null,"kind":"test","locator":"command://pnpm-test","locator_status":"unverified","locator_validation_reason":"不透明或外部 locator 已保留为 UNVERIFIED；Molis Work 不会调用自定义协议","locator_checked_at":"2026-09-10T07:03:28.545Z","locator_workspace_id":null,"digest":null,"captured_at":"2026-09-10T07:03:28.545Z","result":"passed","lifecycle_state":"effective","correction":null,"historical_unmapped":false},"observed_event_cursor":38,"transition":{"goal_id":"CORE","previous_action_token":"2e51258038925f4e17921c9b7541f5c9","projection":{"goal_id":"CORE","contract_revision":1,"progress":"work_recorded","primary_action":{"action_id":"action-8b0b3c4001bbd07472c0f31a","actor":"runtime","kind":"review","status":"ready","target_type":"review_obligation","target_id":"obligation-64b45adb-d01f-4ee5-a9d7-fba2f7dcb9a6","reasons":[]},"actions":[{"action_id":"action-8b0b3c4001bbd07472c0f31a","actor":"runtime","kind":"review","status":"ready","target_type":"review_obligation","target_id":"obligation-64b45adb-d01f-4ee5-a9d7-fba2f7dcb9a6","reasons":[]}],"action_token":"bc49b6de772fa1099fcf9789ccfe42ae","display_status":"continue"},"affected_goals":[{"goal_id":"CORE","contract_revision":1,"progress":"work_recorded","primary_action":{"action_id":"action-8b0b3c4001bbd07472c0f31a","actor":"runtime","kind":"review","status":"ready","target_type":"review_obligation","target_id":"obligation-64b45adb-d01f-4ee5-a9d7-fba2f7dcb9a6","reasons":[]},"action_token":"bc49b6de772fa1099fcf9789ccfe42ae","display_status":"continue"}],"summary":"已记录完成依据","observed_event_cursor":38}}','2026-09-10T07:03:28.545Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','runtime-core','submit_review','demo-core-review','c190c83074aaf56e00148d4ac063185a35144ffe0a09b98d4acf915cdc69ec39','{"review":{"review_id":"review-3c52c9fe-13b8-41ce-92d2-725de601ae6f","project_id":"goalboard-v1-demo","goal_id":"CORE","obligation_id":"obligation-64b45adb-d01f-4ee5-a9d7-fba2f7dcb9a6","claim_id":null,"actor_id":"runtime-core","verdict":"pass","evidence_refs":["evidence-3aaba898-2eb4-4565-acbb-13cccced105f"],"reasoning":"生命周期测试通过","submitted_at":"2026-09-10T07:03:28.550Z"},"observed_event_cursor":40,"transition":{"goal_id":"CORE","previous_action_token":"bc49b6de772fa1099fcf9789ccfe42ae","projection":{"goal_id":"CORE","contract_revision":1,"progress":"verified","primary_action":null,"actions":[],"action_token":"e860ebc1537180e7b4660f8d71ccf5af","display_status":"completed"},"affected_goals":[{"goal_id":"CORE","contract_revision":1,"progress":"verified","primary_action":null,"action_token":"e860ebc1537180e7b4660f8d71ccf5af","display_status":"completed"}],"summary":"已记录复核结果","observed_event_cursor":40}}','2026-09-10T07:03:28.550Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','runtime-interface','claim_goal','demo-interface-claim','6ffbf790d78c5f1a15ce473d4f7d6739b8b1ba547e70941c19dca0ff3be6d630','{"allowed":true,"observed_event_cursor":40,"reasons":[],"claim":{"claim_id":"claim-c44fe62b-c4bf-4b0e-9d14-3f302a74c45b","project_id":"goalboard-v1-demo","goal_id":"INTERFACES","actor_id":"runtime-interface","role":"executor","contract_revision":1,"action_kind":"execute","action_target_id":"INTERFACES","state":"active","capabilities":[],"goal_mode_attestation":false,"resolved_policy":{"goal_mode":"preferred","required_capabilities":[],"self_verification":true,"cross_reviewers":0,"adversarial_reviewers":0,"human_approval":false,"max_lease_seconds":1800},"claimed_at":"2026-09-10T07:03:28.554Z","expires_at":"2026-09-10T07:33:28.554Z","renewed_at":null,"released_at":null,"release_reason":null},"replayed":false}','2026-09-10T07:03:28.553Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','runtime-interface','start_run','demo-interface-run','ee73190f49d01e0b20782352a8aa00df648f62904407861918e968d588e6ff43','{"run":{"run_id":"run-65ec112f-54fe-499a-a41d-b5fc73d14f85","project_id":"goalboard-v1-demo","goal_id":"INTERFACES","claim_id":"claim-c44fe62b-c4bf-4b0e-9d14-3f302a74c45b","actor_id":"runtime-interface","role":"executor","state":"started","block_reason":null,"output_refs":[],"discovery_refs":[],"started_at":"2026-09-10T07:03:28.554Z","ended_at":null},"observed_event_cursor":42}','2026-09-10T07:03:28.554Z');
INSERT INTO idempotency_records VALUES('goalboard-v1-demo','runtime-interface','submit_candidate','demo-candidate','015b8f6ae3d66514b6d8178ff3e626a44aed82ed38376b8609884169bcfd79cb','{"candidate":{"candidate_id":"candidate-b0050ab4-1d01-4556-ac3d-fa0053f69ce2","project_id":"goalboard-v1-demo","submitted_by":"runtime-interface","discovered_in_run_id":"run-65ec112f-54fe-499a-a41d-b5fc73d14f85","proposed_goal":{"title":"让旧数据升级前先看到安全说明","outcome":"用户在升级前知道哪些内容会保留、哪些需要重新整理","why":"旧版数据和当前规则并不完全对应，直接迁移可能让用户误以为缺失内容仍然有效","business_logic":"用户升级时先看到每类旧数据的处理结果；能安全保留的内容明确列出，不能可靠迁移的内容提示重新整理，不会静默丢失或伪造。","acceptance_criteria":[{"statement":"升级报告逐项说明可迁移内容和需要重建的内容","decision_method":"automated_check","pass_condition":"迁移样例没有未解释字段"}]},"proposed_relations":[],"proposed_impacts":[],"proposed_risks":[],"blocking_mode":"none","state":"pending","decision":null,"created_at":"2026-09-10T07:03:28.555Z","decided_at":null},"observed_event_cursor":43}','2026-09-10T07:03:28.555Z');
CREATE TABLE events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL,
          type TEXT NOT NULL,
          object_type TEXT NOT NULL,
          object_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          at TEXT NOT NULL
        );
INSERT INTO events VALUES(1,'4005bba2-9fb1-4282-af2b-25b83e4ee59d','goalboard-v1-demo','demo-user','board.created','board','goalboard-v1-demo','创建 Molis Work 真相源','{"title":"让第一次使用 Molis Work 的人顺利完成一次目标协作"}','2026-09-10T07:03:28.489Z');
INSERT INTO events VALUES(2,'1e0548b8-3bc3-49ef-9352-8d2055cdae7d','goalboard-v1-demo','demo-user','goal.created','goal','V1','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_compound"}','2026-09-10T07:03:28.489Z');
INSERT INTO events VALUES(3,'a89a26dd-4a84-43cd-910e-39c2c41284e4','goalboard-v1-demo','demo-user','goal.created','goal','PLATFORM','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_compound"}','2026-09-10T07:03:28.490Z');
INSERT INTO events VALUES(4,'5b17734a-9a8d-41f6-8aa4-5347bee2c9ea','goalboard-v1-demo','demo-user','goal.created','goal','WORKSPACE','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_compound"}','2026-09-10T07:03:28.504Z');
INSERT INTO events VALUES(5,'834e4eff-f474-4a2c-b261-c08d4414f645','goalboard-v1-demo','demo-user','goal.created','goal','ADOPTION','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_compound"}','2026-09-10T07:03:28.505Z');
INSERT INTO events VALUES(6,'4be81538-8e7a-4b88-850d-dde451f86da3','goalboard-v1-demo','demo-user','goal.created','goal','CORE','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_leaf"}','2026-09-10T07:03:28.505Z');
INSERT INTO events VALUES(7,'d1650f9d-9fb8-462e-ac0e-000f40978de6','goalboard-v1-demo','demo-user','goal.created','goal','INTERFACES','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_leaf"}','2026-09-10T07:03:28.506Z');
INSERT INTO events VALUES(8,'7e46eaab-f9e7-40ec-8293-6b34768a3722','goalboard-v1-demo','demo-user','goal.created','goal','WEB','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_leaf"}','2026-09-10T07:03:28.507Z');
INSERT INTO events VALUES(9,'3c6de0df-0efd-42f0-a9da-7f5db8c9833a','goalboard-v1-demo','demo-user','goal.created','goal','GRAPH','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_leaf"}','2026-09-10T07:03:28.507Z');
INSERT INTO events VALUES(10,'20d383ec-4973-4446-a4f7-5c909901f30e','goalboard-v1-demo','demo-user','goal.created','goal','DESKTOP','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_leaf"}','2026-09-10T07:03:28.507Z');
INSERT INTO events VALUES(11,'c4bee7cd-6369-4a05-8144-84a382442999','goalboard-v1-demo','demo-user','goal.created','goal','RELEASE','创建新 Goal','{"definition_state":"draft","decomposition_state":"abstract"}','2026-09-10T07:03:28.508Z');
INSERT INTO events VALUES(12,'adab0c96-d84f-40df-a154-d9716e5f9534','goalboard-v1-demo','demo-user','goal.created','goal','ONBOARDING','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_leaf"}','2026-09-10T07:03:28.508Z');
INSERT INTO events VALUES(13,'c066123d-8bb0-4bc7-b55f-07a014a262f4','goalboard-v1-demo','demo-user','goal.created','goal','DOCS','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_leaf"}','2026-09-10T07:03:28.509Z');
INSERT INTO events VALUES(14,'c30d9bae-6b25-4911-82c6-1d6875fb80f6','goalboard-v1-demo','demo-user','goal.created','goal','AUTO-CONNECT','创建新 Goal','{"definition_state":"accepted","decomposition_state":"closed_leaf"}','2026-09-10T07:03:28.509Z');
INSERT INTO events VALUES(15,'0e3b4c7f-3fa4-4eeb-b361-1d26779657b1','goalboard-v1-demo','demo-user','relation.added','relation','relation-46303826-25b2-4b8e-ad5e-b76617d90fc9','共同组成第一次完整的 Molis Work 使用体验','{"from_goal_id":"PLATFORM","to_goal_id":"V1","type":"part_of","reason":"共同组成第一次完整的 Molis Work 使用体验"}','2026-09-10T07:03:28.510Z');
INSERT INTO events VALUES(16,'a8f67517-1803-41b7-b450-18b9353870d1','goalboard-v1-demo','demo-user','relation.added','relation','relation-d0cedc75-3cc4-4977-a253-247efa2b82fb','共同组成第一次完整的 Molis Work 使用体验','{"from_goal_id":"WORKSPACE","to_goal_id":"V1","type":"part_of","reason":"共同组成第一次完整的 Molis Work 使用体验"}','2026-09-10T07:03:28.512Z');
INSERT INTO events VALUES(17,'f6f131ad-8701-4d9e-80d0-83ef4a9b3ea3','goalboard-v1-demo','demo-user','relation.added','relation','relation-4814cf00-c15c-4d86-b625-15f7c60df9b7','共同组成第一次完整的 Molis Work 使用体验','{"from_goal_id":"ADOPTION","to_goal_id":"V1","type":"part_of","reason":"共同组成第一次完整的 Molis Work 使用体验"}','2026-09-10T07:03:28.513Z');
INSERT INTO events VALUES(18,'66f71884-9649-4d38-b006-7619fbbba895','goalboard-v1-demo','demo-user','relation.added','relation','relation-9410d190-8f63-466a-8797-14efb68c326d','在 Mock 项目中形成可追溯的产品目标层级','{"from_goal_id":"CORE","to_goal_id":"PLATFORM","type":"part_of","reason":"在 Mock 项目中形成可追溯的产品目标层级"}','2026-09-10T07:03:28.514Z');
INSERT INTO events VALUES(19,'288f4dc5-7b96-410b-9188-c89423c8e4e9','goalboard-v1-demo','demo-user','relation.added','relation','relation-e744e983-eef6-4ea8-ad99-96cd1b73b248','在 Mock 项目中形成可追溯的产品目标层级','{"from_goal_id":"INTERFACES","to_goal_id":"PLATFORM","type":"part_of","reason":"在 Mock 项目中形成可追溯的产品目标层级"}','2026-09-10T07:03:28.515Z');
INSERT INTO events VALUES(20,'ced3ad73-a66d-4c60-9f09-450aa42014b8','goalboard-v1-demo','demo-user','relation.added','relation','relation-8217b2ac-8515-4f15-82de-c772e6c97a23','在 Mock 项目中形成可追溯的产品目标层级','{"from_goal_id":"WEB","to_goal_id":"WORKSPACE","type":"part_of","reason":"在 Mock 项目中形成可追溯的产品目标层级"}','2026-09-10T07:03:28.524Z');
INSERT INTO events VALUES(21,'3d45ee25-eb78-48b2-b880-7eb6cb092b3f','goalboard-v1-demo','demo-user','relation.added','relation','relation-730b96da-261b-4736-9788-7f8f89edcf64','在 Mock 项目中形成可追溯的产品目标层级','{"from_goal_id":"GRAPH","to_goal_id":"WORKSPACE","type":"part_of","reason":"在 Mock 项目中形成可追溯的产品目标层级"}','2026-09-10T07:03:28.525Z');
INSERT INTO events VALUES(22,'64520514-3c85-4d42-879e-57ff5dcb72e7','goalboard-v1-demo','demo-user','relation.added','relation','relation-f5af7868-c03c-4486-975b-01f92da14355','在 Mock 项目中形成可追溯的产品目标层级','{"from_goal_id":"DESKTOP","to_goal_id":"WORKSPACE","type":"part_of","reason":"在 Mock 项目中形成可追溯的产品目标层级"}','2026-09-10T07:03:28.526Z');
INSERT INTO events VALUES(23,'1a594912-70e4-475c-8f3f-0ac467667030','goalboard-v1-demo','demo-user','relation.added','relation','relation-ecd7a888-4fdb-4ff5-8aeb-22b195aa8a45','在 Mock 项目中形成可追溯的产品目标层级','{"from_goal_id":"RELEASE","to_goal_id":"ADOPTION","type":"part_of","reason":"在 Mock 项目中形成可追溯的产品目标层级"}','2026-09-10T07:03:28.527Z');
INSERT INTO events VALUES(24,'98bb304c-9ce3-46f6-976b-2c61706c296c','goalboard-v1-demo','demo-user','relation.added','relation','relation-e62c0749-b7fe-4bd9-9669-e0063c9b289d','在 Mock 项目中形成可追溯的产品目标层级','{"from_goal_id":"ONBOARDING","to_goal_id":"ADOPTION","type":"part_of","reason":"在 Mock 项目中形成可追溯的产品目标层级"}','2026-09-10T07:03:28.527Z');
INSERT INTO events VALUES(25,'d4a784b3-2739-4398-a11f-0ad8a6cbd2a4','goalboard-v1-demo','demo-user','relation.added','relation','relation-fd86817a-3c4e-41b0-8311-a2c55b7daaed','在 Mock 项目中形成可追溯的产品目标层级','{"from_goal_id":"DOCS","to_goal_id":"ADOPTION","type":"part_of","reason":"在 Mock 项目中形成可追溯的产品目标层级"}','2026-09-10T07:03:28.528Z');
INSERT INTO events VALUES(26,'4927695b-c0b0-4bd0-ae0d-bb73508db30d','goalboard-v1-demo','demo-user','relation.added','relation','relation-3db70bd7-947c-44d4-b92f-7c794331177d','共享项目进度前，必须先保证每项工作的状态和完成依据可靠','{"from_goal_id":"INTERFACES","to_goal_id":"CORE","type":"depends_on","reason":"共享项目进度前，必须先保证每项工作的状态和完成依据可靠"}','2026-09-10T07:03:28.528Z');
INSERT INTO events VALUES(27,'c740eeef-9c17-40b5-b155-29247d33fe12','goalboard-v1-demo','demo-user','relation.added','relation','relation-a2944b01-48f2-43a4-8215-bb3d5165fec8','页面显示必须和不同 Runtime 看到的项目进度一致','{"from_goal_id":"WEB","to_goal_id":"INTERFACES","type":"depends_on","reason":"页面显示必须和不同 Runtime 看到的项目进度一致"}','2026-09-10T07:03:28.529Z');
INSERT INTO events VALUES(28,'c8a5255c-fbb0-4458-b080-92df8a2dfef0','goalboard-v1-demo','demo-user','relation.added','relation','relation-6b87504f-8ad9-49a9-acc4-4d75f39eea1d','关系图必须读取不同 Runtime 共享的同一份 Goal 关系事实','{"from_goal_id":"GRAPH","to_goal_id":"INTERFACES","type":"depends_on","reason":"关系图必须读取不同 Runtime 共享的同一份 Goal 关系事实"}','2026-09-10T07:03:28.529Z');
INSERT INTO events VALUES(29,'d2c9656b-feb2-4ab1-aaf3-e1dbec8dfd1d','goalboard-v1-demo','demo-user','relation.added','relation','relation-5e6401d7-b1dc-4a94-8c53-f04539921f6a','桌面工作站必须先建立可靠的 Goal 状态与完成依据','{"from_goal_id":"DESKTOP","to_goal_id":"CORE","type":"depends_on","reason":"桌面工作站必须先建立可靠的 Goal 状态与完成依据"}','2026-09-10T07:03:28.530Z');
INSERT INTO events VALUES(30,'350f3de8-5eab-49f0-a7fd-b32c4a36fe94','goalboard-v1-demo','demo-user','relation.added','relation','relation-341fe1f6-94a5-4b9d-96d8-1481878e7570','首次体验需要建立在可重复的安装与接入路径上','{"from_goal_id":"ONBOARDING","to_goal_id":"RELEASE","type":"depends_on","reason":"首次体验需要建立在可重复的安装与接入路径上"}','2026-09-10T07:03:28.530Z');
INSERT INTO events VALUES(31,'f5dcb3fd-64d7-43fc-8ec6-7463b65de061','goalboard-v1-demo','demo-user','relation.added','relation','relation-26184b19-74b6-4509-a239-b2c3d9ef3b67','README 的演示必须来自已经走通的首次体验','{"from_goal_id":"DOCS","to_goal_id":"ONBOARDING","type":"depends_on","reason":"README 的演示必须来自已经走通的首次体验"}','2026-09-10T07:03:28.530Z');
INSERT INTO events VALUES(33,'123a51e2-5d73-4cfc-ba4f-2fe994fb5d2d','goalboard-v1-demo','demo-user','goal.trashed','goal','AUTO-CONNECT','这会替用户猜项目；当前方案只展示历史候选，并再次询问用户','{"trash_record_id":"trash-c5c4a4b4-7cc5-45b5-94a4-dcd93556680b","deactivated_relation_ids":[],"active_goal_cleared":false}','2026-09-10T07:03:28.538Z');
INSERT INTO events VALUES(44,'0a7bbc6e-88f6-4a94-87c7-944be0ff82e4','goalboard-v1-demo','migration-user','goal.created','goal','OLD-HUMAN','创建新 Goal','{"definition_state":"draft","decomposition_state":"abstract"}','2026-09-10T07:03:28.560Z');
INSERT INTO events VALUES(45,'488bf575-5e66-484a-a26f-163e0097098a','goalboard-v1-demo','migration-user','goal.created','goal','OLD-POLICY','创建新 Goal','{"definition_state":"draft","decomposition_state":"abstract"}','2026-09-10T07:03:28.560Z');
INSERT INTO events VALUES(46,'7c1558b1-e478-47b3-9f27-0c1954fc8a6d','goalboard-v1-demo','migration-user','goal.created','goal','OLD-RISK','创建新 Goal','{"definition_state":"draft","decomposition_state":"abstract"}','2026-09-10T07:03:28.561Z');
INSERT INTO events VALUES(47,'2abf18de-a998-4a91-9bbc-d922db58334c','goalboard-v1-demo','mixed-user','goal.created','goal','MIXED-OWNER','创建新 Goal','{"definition_state":"draft","decomposition_state":"abstract"}','2026-09-10T07:29:38.098Z');
INSERT INTO events VALUES(48,'gevt-a47aa75e-722e-41ac-8896-e59373c12681','goalboard-v1-demo','mixed-runtime','goal.event_config.updated','goal_event_config','MIXED-OWNER','登记 Goal 局部事件配置','{"config_version":1,"types":[{"type_id":"check","version":1,"name":"实际核对","purpose":"保留真实支持","source":{"kind":"local","label":"当前 Goal 局部定义"},"fields":[{"field_id":"result","name":"结果","purpose":"核对结果","format":"text","required":true,"source":{"kind":"local"}}]}],"requirement_bindings":[],"adopted_planning":[]}','2026-09-10T07:29:38.102Z');
INSERT INTO events VALUES(49,'gevt-75b666e9-56d7-4929-b6d0-7474b5937be3','goalboard-v1-demo','mixed-runtime','goal.work_event.recorded','goal_work_event','gevt-75b666e9-56d7-4929-b6d0-7474b5937be3','结果核对','{"type_id":"check","type_version":1,"fields":{"result":"真实结果可以打开"},"judgments":[{"requirement_id":"MIXED-C1","verdict":"supports"}]}','2026-09-10T07:29:38.103Z');
INSERT INTO events VALUES(50,'0fc8c18e-4b3e-4606-8896-c093be12c247','goalboard-v1-demo','mixed-user','policy.added_from_tree_proposal','policy','mixed-project-human','本项目完成必须由用户验收','{"proposal_item_id":"old-policy-decision","goal_id":null,"scope":"project_default","replaced_binding_ids":[]}','2026-09-10T07:29:38.105Z');
INSERT INTO events VALUES(51,'gevt-f4b4a960-29b4-4e3b-861c-53a8c6501a7b','goalboard-v1-demo','existing-user','goal.event_state.user_decision','goal_work_event','gevt-f4b4a960-29b4-4e3b-861c-53a8c6501a7b','记录用户决定','{"operation":"user_decision","decision_id":"gdec-10ae30b3-8436-48de-97a4-2b547845901b","governance_decision_id":"gedec-97ffa149-4a53-4ae0-b46d-be5d90c43685","request_id":null,"selected_option_id":null,"conclusion":"我已经核对本 Goal 的当前交付，同意满足人工验收责任；剩余输入遗漏修复后可以完成","accepts_requirements":false,"effects":[{"kind":"authorize_action","action":"complete"}],"scope":{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"},"authorized_change":null,"config_version":1,"agreement_version":1}','2026-09-10T08:10:41.750Z');
INSERT INTO events VALUES(52,'gevt-5927be9a-4053-479e-b471-66b9cd948102','goalboard-v1-demo','existing-runtime','goal.event_state.closure_submitted','goal_work_event','gevt-5927be9a-4053-479e-b471-66b9cd948102','记录完成报告但未生效','{"operation":"closure_submitted","kind":"complete","result":"实际结果可读","reason":"保留真实人工批准，核对剩余风险","completion_applied":false,"unmet_reasons":[{"code":"event_closure.blocking_risk","message":"未解决的完成风险：交付输入尚有缺口"}],"expected_config_version":1,"expected_agreement_version":1,"config_version":1,"agreement_version":1}','2026-09-10T08:10:41.753Z');
INSERT INTO events VALUES(54,'gevt-d3878186-7ae3-4167-91ee-f0b46db4bb05','goalboard-v1-demo','migration:36','goal.event_state.concern_opened','goal_work_event','gevt-d3878186-7ae3-4167-91ee-f0b46db4bb05','迁入完成阻塞：交付输入尚有缺口','{"operation":"concern_opened","concern_id":"imported-risk:MIXED-OWNER:approved-completion-risk","title":"交付输入尚有缺口","statement":"交付输入尚有缺口；输入全部补齐","scope":{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"},"blocks_closure":true}','2026-10-04T20:13:22.280Z');
INSERT INTO events VALUES(55,'gevt-51870236-d7fa-40d3-aaa8-76029c2480f4','goalboard-v1-demo','migration:36','goal.event_state.concern_opened','goal_work_event','gevt-51870236-d7fa-40d3-aaa8-76029c2480f4','迁入完成阻塞：共享输入记录仍有遗漏','{"operation":"concern_opened","concern_id":"imported-risk:MIXED-OWNER:mixed-shared-risk","title":"共享输入记录仍有遗漏","statement":"共享输入记录仍有遗漏；缺失记录全部补齐","scope":{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"},"blocks_closure":true}','2026-10-04T20:13:22.280Z');
INSERT INTO events VALUES(56,'gevt-fbcdd74a-6cf4-438b-8915-2eddc4a4cf0f','goalboard-v1-demo','migration:36','goal.event_state.concern_opened','goal_work_event','gevt-fbcdd74a-6cf4-438b-8915-2eddc4a4cf0f','迁入完成阻塞：共享输入记录仍有遗漏','{"operation":"concern_opened","concern_id":"imported-risk:OLD-HUMAN:mixed-shared-risk","title":"共享输入记录仍有遗漏","statement":"共享输入记录仍有遗漏；缺失记录全部补齐","scope":{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"},"blocks_closure":true}','2026-10-04T20:13:22.280Z');
INSERT INTO events VALUES(57,'gevt-664088c7-88c8-4358-b8ce-6f49f5aa48ac','goalboard-v1-demo','migration:36','goal.event_state.concern_opened','goal_work_event','gevt-664088c7-88c8-4358-b8ce-6f49f5aa48ac','迁入完成阻塞：付款记录存在遗漏，结果未确认','{"operation":"concern_opened","concern_id":"imported-risk:OLD-RISK:legacy-completion-risk","title":"付款记录存在遗漏，结果未确认","statement":"付款记录存在遗漏，结果未确认；全部付款记录可读取","scope":{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"},"blocks_closure":true}','2026-10-04T20:13:22.280Z');
CREATE TABLE context_edges (
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('personal', 'team_project')),
    scope_id TEXT NOT NULL,
    edge_key TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    relation_type TEXT NOT NULL,
    source_json TEXT NOT NULL,
    target_json TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    cause TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'removed')),
    PRIMARY KEY (scope_kind, scope_id, edge_key, revision)
  );
CREATE TABLE plugin_overview_rows (
  install_id TEXT NOT NULL CHECK (length(install_id) BETWEEN 1 AND 200),
  kind TEXT NOT NULL CHECK (kind IN ('task', 'event', 'notification', 'brief', 'background_task', 'scheduled_run')),
  row_id TEXT NOT NULL CHECK (length(row_id) BETWEEN 1 AND 200),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  status TEXT CHECK (status IS NULL OR status IN ('open', 'done', 'cancelled')),
  due_at TEXT,
  remind_at TEXT,
  priority INTEGER CHECK (priority IS NULL OR priority BETWEEN 0 AND 3),
  tags_json TEXT,
  starts_at TEXT,
  ends_at TEXT,
  all_day INTEGER CHECK (all_day IS NULL OR all_day IN (0, 1)),
  time_zone TEXT,
  level TEXT CHECK (level IS NULL OR level IN ('info', 'warning', 'urgent')),
  source TEXT,
  occurred_at TEXT,
  summary TEXT,
  state TEXT,
  waiting INTEGER CHECK (waiting IS NULL OR waiting IN (0, 1)),
  started_at TEXT,
  reports_to TEXT CHECK (reports_to IS NULL OR reports_to = 'assistant'),
  missed_at TEXT,
  needs_json TEXT,
  open_surface TEXT,
  open_id TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (install_id, kind, row_id)
);
CREATE TABLE attention_entries (
      project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
      entry_id TEXT NOT NULL,
      owner_plugin_uuid TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'done', 'dismissed')),
      detail_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      PRIMARY KEY (project_id, entry_id)
    );
CREATE TABLE attention_events (
      event_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      owner_plugin_uuid TEXT NOT NULL,
      type TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      at TEXT NOT NULL
    );
CREATE TABLE attention_dispositions (
      project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
      owner_plugin_uuid TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'done', 'dismissed')),
      seen_revision INTEGER NOT NULL CHECK (seen_revision >= 1),
      content_digest TEXT NOT NULL,
      by_actor TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (project_id, owner_plugin_uuid, entry_id)
    );
CREATE TABLE opaque_blobs (
    namespace TEXT NOT NULL, key TEXT NOT NULL, opaque TEXT NOT NULL, cas_token TEXT NOT NULL,
    PRIMARY KEY (namespace, key)
  );
CREATE TABLE plugin_runtime_installs (install_id TEXT PRIMARY KEY, record_json TEXT NOT NULL);
CREATE TABLE plugin_runtime_release_artifacts (
      plugin_id TEXT NOT NULL,
      publisher_signature TEXT NOT NULL,
      version TEXT NOT NULL,
      manifest_digest TEXT NOT NULL,
      artifact_json TEXT NOT NULL,
      PRIMARY KEY (plugin_id, publisher_signature, version, manifest_digest)
    );
CREATE TABLE plugin_private_values (
      install_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      item_value TEXT NOT NULL,
      PRIMARY KEY (install_id, item_key)
    );
CREATE TABLE plugin_events (
      event_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      event_type_id TEXT NOT NULL,
      type_version INTEGER NOT NULL,
      source_plugin_id TEXT NOT NULL,
      source_install_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      correlation_id TEXT,
      occurred_at TEXT NOT NULL
    );
CREATE TABLE plugin_event_cursors (
      project_id TEXT NOT NULL,
      subscriber_plugin_id TEXT NOT NULL,
      subscriber_install_id TEXT NOT NULL,
      subscriber_generation TEXT NOT NULL,
      revision TEXT NOT NULL DEFAULT '',
      source_plugin_id TEXT NOT NULL,
      event_type_id TEXT NOT NULL,
      type_version INTEGER NOT NULL,
      delivered_sequence INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL,
      retry_at TEXT,
      last_error_code TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, subscriber_plugin_id, subscriber_install_id, subscriber_generation, source_plugin_id, event_type_id, type_version)
    );
CREATE TABLE plugin_event_resolutions (
      resolution_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, subscriber_plugin_id TEXT NOT NULL, record_json TEXT NOT NULL
    );
CREATE TABLE plugin_notifications (
      notification_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      sender_plugin_id TEXT NOT NULL,
      sender_install_id TEXT NOT NULL,
      sender_generation TEXT NOT NULL,
      key TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      body TEXT NOT NULL,
      open_plugin_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      delivered_at TEXT,
      item_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error_code TEXT,
      UNIQUE (sender_install_id, sender_generation, key)
    );
CREATE TABLE plugin_port_bindings (
      project_id TEXT NOT NULL,
      target_plugin_id TEXT NOT NULL,
      target_port TEXT NOT NULL,
      source_plugin_id TEXT NOT NULL,
      source_port TEXT NOT NULL,
      origin TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, target_plugin_id, target_port)
    );
CREATE TABLE plugin_port_artifact_bindings (
      project_id TEXT NOT NULL,
      target_plugin_id TEXT NOT NULL,
      target_port TEXT NOT NULL,
      artifact_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      actor_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (project_id, target_plugin_id, target_port)
    );
CREATE TABLE plugin_input_groups (
      project_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, plugin_id)
    );
CREATE TABLE plugin_port_outputs (
      project_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      port TEXT NOT NULL,
      artifact_id TEXT,
      version INTEGER,
      invalidated_reason TEXT,
      scope_key TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, plugin_id, port)
    );
CREATE TABLE plugin_project_databases (
      plugin_id TEXT PRIMARY KEY,
      publisher_signature TEXT NOT NULL,
      store_name TEXT NOT NULL UNIQUE,
      version INTEGER NOT NULL CHECK (version >= 1),
      tables_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
INSERT INTO plugin_project_databases VALUES('1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','official-goals-binding','goals',1,'["acceptance_criteria","acceptance_goal_idx","boards","goal_event_agreements","goal_event_applied_decisions","goal_event_applied_decisions_goal_idx","goal_event_closures","goal_event_closures_goal_idx","goal_event_concerns","goal_event_concerns_goal_idx","goal_event_config_versions","goal_event_configs","goal_event_decision_requests","goal_event_decision_requests_goal_idx","goal_event_progress_summaries","goal_event_progress_summaries_goal_idx","goal_event_requirement_bindings","goal_event_state_owners","goal_event_types","goal_event_types_goal_idx","goal_event_work_status","goal_relations","goal_requirement_links","goal_trash_one_open_per_goal","goal_trash_records","goal_trash_records_goal_idx","goal_trash_relation_records","goal_trash_relation_records_relation_idx","goal_tree_item_effects","goal_tree_item_effects_proposal_idx","goal_tree_proposal_items","goal_tree_proposal_items_project_idx","goal_tree_proposal_items_proposal_idx","goal_tree_proposals","goal_tree_proposals_project_idx","goal_tree_proposals_supersedes_idx","goal_work_events","goal_work_events_goal_seq_idx","goals","goals_archive_idx","goals_ready_idx","goals_trash_idx","input_bindings","relations_from_idx","relations_to_idx","sync_10e5df2f041716900b0b9f1d7dab_aggregate_editor_versions","sync_10e5df2f041716900b0b9f1d7dab_context","sync_10e5df2f041716900b0b9f1d7dab_context_delete","sync_10e5df2f041716900b0b9f1d7dab_context_insert","sync_10e5df2f041716900b0b9f1d7dab_context_update","sync_10e5df2f041716900b0b9f1d7dab_journal","sync_10e5df2f041716900b0b9f1d7dab_replica_changes","sync_10e5df2f041716900b0b9f1d7dab_replica_changes_key","sync_10e5df2f041716900b0b9f1d7dab_replica_conflicts","sync_10e5df2f041716900b0b9f1d7dab_replica_heads","sync_10e5df2f041716900b0b9f1d7dab_replica_outbox","sync_10e5df2f041716900b0b9f1d7dab_replica_resolutions","sync_10e5df2f041716900b0b9f1d7dab_replica_state","sync_10e5df2f041716900b0b9f1d7dab_track_0_delete","sync_10e5df2f041716900b0b9f1d7dab_track_0_insert","sync_10e5df2f041716900b0b9f1d7dab_track_0_update","sync_10e5df2f041716900b0b9f1d7dab_track_10_delete","sync_10e5df2f041716900b0b9f1d7dab_track_10_insert","sync_10e5df2f041716900b0b9f1d7dab_track_10_update","sync_10e5df2f041716900b0b9f1d7dab_track_11_delete","sync_10e5df2f041716900b0b9f1d7dab_track_11_insert","sync_10e5df2f041716900b0b9f1d7dab_track_11_update","sync_10e5df2f041716900b0b9f1d7dab_track_12_delete","sync_10e5df2f041716900b0b9f1d7dab_track_12_insert","sync_10e5df2f041716900b0b9f1d7dab_track_12_update","sync_10e5df2f041716900b0b9f1d7dab_track_13_delete","sync_10e5df2f041716900b0b9f1d7dab_track_13_insert","sync_10e5df2f041716900b0b9f1d7dab_track_13_update","sync_10e5df2f041716900b0b9f1d7dab_track_14_delete","sync_10e5df2f041716900b0b9f1d7dab_track_14_insert","sync_10e5df2f041716900b0b9f1d7dab_track_14_update","sync_10e5df2f041716900b0b9f1d7dab_track_15_delete","sync_10e5df2f041716900b0b9f1d7dab_track_15_insert","sync_10e5df2f041716900b0b9f1d7dab_track_15_update","sync_10e5df2f041716900b0b9f1d7dab_track_16_delete","sync_10e5df2f041716900b0b9f1d7dab_track_16_insert","sync_10e5df2f041716900b0b9f1d7dab_track_16_update","sync_10e5df2f041716900b0b9f1d7dab_track_17_delete","sync_10e5df2f041716900b0b9f1d7dab_track_17_insert","sync_10e5df2f041716900b0b9f1d7dab_track_17_update","sync_10e5df2f041716900b0b9f1d7dab_track_18_delete","sync_10e5df2f041716900b0b9f1d7dab_track_18_insert","sync_10e5df2f041716900b0b9f1d7dab_track_18_update","sync_10e5df2f041716900b0b9f1d7dab_track_19_delete","sync_10e5df2f041716900b0b9f1d7dab_track_19_insert","sync_10e5df2f041716900b0b9f1d7dab_track_19_update","sync_10e5df2f041716900b0b9f1d7dab_track_1_delete","sync_10e5df2f041716900b0b9f1d7dab_track_1_insert","sync_10e5df2f041716900b0b9f1d7dab_track_1_update","sync_10e5df2f041716900b0b9f1d7dab_track_20_delete","sync_10e5df2f041716900b0b9f1d7dab_track_20_insert","sync_10e5df2f041716900b0b9f1d7dab_track_20_update","sync_10e5df2f041716900b0b9f1d7dab_track_21_delete","sync_10e5df2f041716900b0b9f1d7dab_track_21_insert","sync_10e5df2f041716900b0b9f1d7dab_track_21_update","sync_10e5df2f041716900b0b9f1d7dab_track_22_delete","sync_10e5df2f041716900b0b9f1d7dab_track_22_insert","sync_10e5df2f041716900b0b9f1d7dab_track_22_update","sync_10e5df2f041716900b0b9f1d7dab_track_23_delete","sync_10e5df2f041716900b0b9f1d7dab_track_23_insert","sync_10e5df2f041716900b0b9f1d7dab_track_23_update","sync_10e5df2f041716900b0b9f1d7dab_track_2_delete","sync_10e5df2f041716900b0b9f1d7dab_track_2_insert","sync_10e5df2f041716900b0b9f1d7dab_track_2_update","sync_10e5df2f041716900b0b9f1d7dab_track_3_delete","sync_10e5df2f041716900b0b9f1d7dab_track_3_insert","sync_10e5df2f041716900b0b9f1d7dab_track_3_update","sync_10e5df2f041716900b0b9f1d7dab_track_4_delete","sync_10e5df2f041716900b0b9f1d7dab_track_4_insert","sync_10e5df2f041716900b0b9f1d7dab_track_4_update","sync_10e5df2f041716900b0b9f1d7dab_track_5_delete","sync_10e5df2f041716900b0b9f1d7dab_track_5_insert","sync_10e5df2f041716900b0b9f1d7dab_track_5_update","sync_10e5df2f041716900b0b9f1d7dab_track_6_delete","sync_10e5df2f041716900b0b9f1d7dab_track_6_insert","sync_10e5df2f041716900b0b9f1d7dab_track_6_update","sync_10e5df2f041716900b0b9f1d7dab_track_7_delete","sync_10e5df2f041716900b0b9f1d7dab_track_7_insert","sync_10e5df2f041716900b0b9f1d7dab_track_7_update","sync_10e5df2f041716900b0b9f1d7dab_track_8_delete","sync_10e5df2f041716900b0b9f1d7dab_track_8_insert","sync_10e5df2f041716900b0b9f1d7dab_track_8_update","sync_10e5df2f041716900b0b9f1d7dab_track_9_delete","sync_10e5df2f041716900b0b9f1d7dab_track_9_insert","sync_10e5df2f041716900b0b9f1d7dab_track_9_update"]','2026-11-03T17:48:08.342Z');
INSERT INTO plugin_project_databases VALUES('41df8c2c-f1c7-4cd6-8f20-e59848760bc1','official-inbox-binding','inbox',1,'["inbox_scene_bindings"]','2026-11-03T17:48:08.342Z');
INSERT INTO plugin_project_databases VALUES('4bf2ba62-9fbf-4992-afb8-a439d8224336','official-schedule-binding','schedule',1,'["schedule_conversation_tasks","schedule_conversation_tasks_enabled_idx","schedule_conversation_turns","schedule_conversation_turns_task_idx","schedule_missed_runs","schedule_operation_occurrences","schedule_operations","schedule_plugin_reminders","schedule_plugin_reminders_owner","sync_25a8ae761df2139b5bf49065902f_aggregate_editor_versions","sync_25a8ae761df2139b5bf49065902f_context","sync_25a8ae761df2139b5bf49065902f_replica_changes","sync_25a8ae761df2139b5bf49065902f_replica_changes_key","sync_25a8ae761df2139b5bf49065902f_replica_conflicts","sync_25a8ae761df2139b5bf49065902f_replica_heads","sync_25a8ae761df2139b5bf49065902f_replica_outbox","sync_25a8ae761df2139b5bf49065902f_replica_resolutions","sync_25a8ae761df2139b5bf49065902f_replica_state","sync_25a8ae761df2139b5bf49065902f_track_0_delete","sync_25a8ae761df2139b5bf49065902f_track_0_insert","sync_25a8ae761df2139b5bf49065902f_track_0_update","sync_25a8ae761df2139b5bf49065902f_track_1_delete","sync_25a8ae761df2139b5bf49065902f_track_1_insert","sync_25a8ae761df2139b5bf49065902f_track_1_update"]','2026-11-03T17:48:08.342Z');
INSERT INTO plugin_project_databases VALUES('04e96c4f-993a-405f-8b01-d65d1b47ef51','official-feed-binding','feed',1,'["feed_item_events","feed_item_events_project_item_idx","feed_items","feed_items_project_signal_idx","feed_items_project_source_external_idx","feed_items_project_updated_idx","feed_materials","feed_materials_project_item_idx","feed_missed_pulls","feed_out_rules","feed_out_rules_project_enabled_idx","feed_source_runs","feed_source_runs_project_source_idx","feed_sources","feed_sources_project_updated_idx","listener_deliveries","listener_deliveries_recovery_idx","listener_instances","signal_events","signal_events_project_source_idx","signal_revisions","signals","signals_project_source_observed_idx","source_events","source_events_project_source_idx","sync_8443e8fac51a4437697f7ff8576e_aggregate_editor_versions","sync_8443e8fac51a4437697f7ff8576e_context","sync_8443e8fac51a4437697f7ff8576e_replica_changes","sync_8443e8fac51a4437697f7ff8576e_replica_changes_key","sync_8443e8fac51a4437697f7ff8576e_replica_conflicts","sync_8443e8fac51a4437697f7ff8576e_replica_heads","sync_8443e8fac51a4437697f7ff8576e_replica_outbox","sync_8443e8fac51a4437697f7ff8576e_replica_resolutions","sync_8443e8fac51a4437697f7ff8576e_replica_state","sync_8443e8fac51a4437697f7ff8576e_track_0_delete","sync_8443e8fac51a4437697f7ff8576e_track_0_insert","sync_8443e8fac51a4437697f7ff8576e_track_0_update","sync_a497a71345c377679586e3a78983_aggregate_editor_versions","sync_a497a71345c377679586e3a78983_context","sync_a497a71345c377679586e3a78983_replica_changes","sync_a497a71345c377679586e3a78983_replica_changes_key","sync_a497a71345c377679586e3a78983_replica_conflicts","sync_a497a71345c377679586e3a78983_replica_heads","sync_a497a71345c377679586e3a78983_replica_outbox","sync_a497a71345c377679586e3a78983_replica_resolutions","sync_a497a71345c377679586e3a78983_replica_state","sync_a497a71345c377679586e3a78983_track_0_delete","sync_a497a71345c377679586e3a78983_track_0_insert","sync_a497a71345c377679586e3a78983_track_0_update","sync_a497a71345c377679586e3a78983_track_1_delete","sync_a497a71345c377679586e3a78983_track_1_insert","sync_a497a71345c377679586e3a78983_track_1_update","sync_deb6de91d94caad3d5d8deb22632_aggregate_editor_versions","sync_deb6de91d94caad3d5d8deb22632_context","sync_deb6de91d94caad3d5d8deb22632_replica_changes","sync_deb6de91d94caad3d5d8deb22632_replica_changes_key","sync_deb6de91d94caad3d5d8deb22632_replica_conflicts","sync_deb6de91d94caad3d5d8deb22632_replica_heads","sync_deb6de91d94caad3d5d8deb22632_replica_outbox","sync_deb6de91d94caad3d5d8deb22632_replica_resolutions","sync_deb6de91d94caad3d5d8deb22632_replica_state","sync_deb6de91d94caad3d5d8deb22632_track_0_delete","sync_deb6de91d94caad3d5d8deb22632_track_0_insert","sync_deb6de91d94caad3d5d8deb22632_track_0_update","sync_deb6de91d94caad3d5d8deb22632_track_1_delete","sync_deb6de91d94caad3d5d8deb22632_track_1_insert","sync_deb6de91d94caad3d5d8deb22632_track_1_update","sync_deb6de91d94caad3d5d8deb22632_track_2_delete","sync_deb6de91d94caad3d5d8deb22632_track_2_insert","sync_deb6de91d94caad3d5d8deb22632_track_2_update","sync_deb6de91d94caad3d5d8deb22632_track_3_delete","sync_deb6de91d94caad3d5d8deb22632_track_3_insert","sync_deb6de91d94caad3d5d8deb22632_track_3_update","sync_deb6de91d94caad3d5d8deb22632_track_4_delete","sync_deb6de91d94caad3d5d8deb22632_track_4_insert","sync_deb6de91d94caad3d5d8deb22632_track_4_update","sync_deb6de91d94caad3d5d8deb22632_track_5_delete","sync_deb6de91d94caad3d5d8deb22632_track_5_insert","sync_deb6de91d94caad3d5d8deb22632_track_5_update"]','2026-11-03T17:48:08.342Z');
INSERT INTO plugin_project_databases VALUES('4195638c-0ef3-4d89-9f95-e97baad5e8c8','official-coding-binding','coding',1,'["coding_input_versions","coding_inputs","coding_plan_drafts","coding_plan_versions","coding_saved_history","coding_sessions","coding_sessions_updated_idx","sync_fe960bdda7f1f02f1c6e05d1fbbf_aggregate_editor_versions","sync_fe960bdda7f1f02f1c6e05d1fbbf_context","sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes","sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes_key","sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_conflicts","sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_heads","sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_outbox","sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_resolutions","sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_0_delete","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_0_insert","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_0_update","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_1_delete","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_1_insert","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_1_update","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_2_delete","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_2_insert","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_2_update","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_3_delete","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_3_insert","sync_fe960bdda7f1f02f1c6e05d1fbbf_track_3_update"]','2026-11-03T17:48:08.342Z');
INSERT INTO plugin_project_databases VALUES('a2be2d9f-0fd8-4326-bf3a-fe0b50d0c1fe','official-risk-binding','risk',1,'["risk_editor_versions","risk_events","risk_events_risk_idx","risk_items","risk_items_status_idx","risk_links","risk_links_subject_idx","sync_47ab0a2905b410a4f9874864f8e8_aggregate_editor_versions","sync_47ab0a2905b410a4f9874864f8e8_context","sync_47ab0a2905b410a4f9874864f8e8_replica_changes","sync_47ab0a2905b410a4f9874864f8e8_replica_changes_key","sync_47ab0a2905b410a4f9874864f8e8_replica_conflicts","sync_47ab0a2905b410a4f9874864f8e8_replica_heads","sync_47ab0a2905b410a4f9874864f8e8_replica_outbox","sync_47ab0a2905b410a4f9874864f8e8_replica_resolutions","sync_47ab0a2905b410a4f9874864f8e8_replica_state","sync_47ab0a2905b410a4f9874864f8e8_track_0_delete","sync_47ab0a2905b410a4f9874864f8e8_track_0_insert","sync_47ab0a2905b410a4f9874864f8e8_track_0_update"]','2026-11-03T17:48:08.342Z');
CREATE TABLE schedule_jobs (
      job_id TEXT PRIMARY KEY,
      plugin_id TEXT NOT NULL,
      capability_id TEXT NOT NULL,
      object_ref TEXT NOT NULL,
      title TEXT NOT NULL,
      recurrence_kind TEXT NOT NULL CHECK (recurrence_kind IN ('once', 'interval')),
      interval_ms INTEGER,
      next_due_at TEXT NOT NULL,
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      lease_until TEXT,
      lease_token TEXT,
      last_wakeup_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (plugin_id, capability_id, object_ref)
    );
CREATE TABLE schedule_wakeups (
      wakeup_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      due_at TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL CHECK (status IN ('ok', 'failed', 'plugin_unavailable')),
      detail TEXT,
      FOREIGN KEY (job_id) REFERENCES schedule_jobs(job_id)
    );
CREATE TABLE schedule_action_bindings (
  job_id TEXT PRIMARY KEY REFERENCES schedule_jobs(job_id) ON DELETE CASCADE,
  install_id TEXT NOT NULL,
  installation_generation TEXT NOT NULL,
  action_version INTEGER NOT NULL CHECK (action_version > 0)
);
CREATE TABLE material_recent_uses (
  caller_kind TEXT NOT NULL CHECK (caller_kind IN ('user', 'plugin')),
  caller_id TEXT NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  ref_json TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  used_at TEXT NOT NULL,
  PRIMARY KEY (caller_kind, caller_id, subject_kind, subject_id)
);
CREATE TABLE artifacts_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO artifacts_replica_state VALUES(1,'03b242792ed5facad53943160972214d',0,0);
CREATE TABLE artifacts_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE artifacts_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE artifacts_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE artifacts_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE artifacts_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE process_items_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO process_items_replica_state VALUES(1,'cf0eb7426c27d81df01f69ff63bdaf2a',0,0);
CREATE TABLE process_items_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE process_items_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE process_items_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE process_items_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE process_items_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE builder_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO builder_replica_state VALUES(1,'c34e98d99e24534c78c9c4254bf49772',0,0);
CREATE TABLE builder_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE builder_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE builder_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE builder_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE builder_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE surface_corrections (
    actor_id TEXT NOT NULL,
    slot_key TEXT NOT NULL,
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    correction TEXT NOT NULL,
    form TEXT,
    position INTEGER,
    revision INTEGER NOT NULL,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (actor_id, slot_key, subject_kind, subject_id, correction)
  );
CREATE TABLE project_review_decisions (
  decision_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  request_id TEXT,
  request_key TEXT,
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  recorded_at TEXT NOT NULL,
  CHECK ((request_id IS NULL) = (request_key IS NULL)),
  UNIQUE(project_id, request_id),
  UNIQUE(project_id, request_key)
);
INSERT INTO project_review_decisions VALUES('gedec-97ffa149-4a53-4ae0-b46d-be5d90c43685','goalboard-v1-demo','web-event-decision:approved-policy-before-migration','web-event-decision:approved-policy-before-migration','{"actor_id":"existing-user","choice_fingerprint":"f7e2792c3ddffa5dd648ae45b344241c4f4e28910e4b28addf1cffd1bd682240","decided_at":"2026-09-10T08:10:41.750Z","decision":"apply","decision_id":"gedec-97ffa149-4a53-4ae0-b46d-be5d90c43685","note":"我已经核对本 Goal 的当前交付，同意满足人工验收责任；剩余输入遗漏修复后可以完成","outcome_digest":"sha256:53126644e4bd256e2bf5d7e06b043a401488ce4ec3be94372b0373986ff92463","publisher_signature":"official-goals-binding","reference":{"id":"web-event-decision:approved-policy-before-migration","owner":{"install_id":"fixture-goals","installation_generation":"fixture-generation","kind":"trusted-decision","plugin_id":"1bb0edb2-133e-4ec8-a8aa-f6461b1ba891","project_id":"goalboard-v1-demo","scope":"project"},"version":"2026-09-10T08:10:41.750Z"},"request_key":"web-event-decision:approved-policy-before-migration","review":{"requirements":[],"target":{"owner":{"install_id":"fixture-goals","installation_generation":"fixture-generation","kind":"plugin","plugin_id":"1bb0edb2-133e-4ec8-a8aa-f6461b1ba891","project_id":"goalboard-v1-demo","provider_id":"1bb0edb2-133e-4ec8-a8aa-f6461b1ba891","scope":"project"},"subject":{"id":"MIXED-OWNER","kind":"goal"},"version":"2026-09-10T08:10:41.750Z"}},"source":{"actor_id":"existing-user","entry":{"conversation_ref":"web:goalboard-v1-demo","message_ref":"web-event-decision:approved-policy-before-migration","source":"web"},"kind":"person"}}','2026-09-10T08:10:41.750Z');
CREATE TABLE project_approval_rules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  scope_json TEXT NOT NULL CHECK (json_valid(scope_json)),
  rule_order INTEGER NOT NULL CHECK (rule_order > 0),
  requires_person INTEGER CHECK (requires_person IN (0, 1)),
  revision INTEGER NOT NULL CHECK (revision > 0),
  state TEXT NOT NULL CHECK (state IN ('active', 'replaced', 'withdrawn')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  changed_by TEXT,
  changed_at TEXT,
  change_reason TEXT,
  CHECK ((changed_by IS NULL) = (changed_at IS NULL)),
  CHECK ((changed_at IS NULL) = (change_reason IS NULL))
);
INSERT INTO project_approval_rules VALUES('legacy-explicit-human','goalboard-v1-demo','{"kind":"object","owner":{"kind":"plugin","plugin_id":"1bb0edb2-133e-4ec8-a8aa-f6461b1ba891","publisher_signature":"official-goals-binding"},"subject":{"id":"OLD-POLICY","kind":"goal"}}',1,1,1,'active','migration-user','2026-09-10T07:03:28.561Z','用户明确要求完成前亲自验收',NULL,NULL,NULL);
INSERT INTO project_approval_rules VALUES('mixed-project-human','goalboard-v1-demo','{"kind":"project_default","owner":{"kind":"plugin","plugin_id":"1bb0edb2-133e-4ec8-a8aa-f6461b1ba891","publisher_signature":"official-goals-binding"}}',2,1,1,'active','mixed-user','2026-09-10T07:29:38.105Z','本项目完成必须由用户验收',NULL,NULL,NULL);
CREATE TABLE project_approvals_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO project_approvals_replica_state VALUES(1,'f92f4bbf8c43b2bbcbbcb22d69a66115',0,0);
CREATE TABLE project_approvals_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE project_approvals_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE project_approvals_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE project_approvals_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE project_approvals_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE project_runtime_settings (project_id TEXT PRIMARY KEY, runtime_id TEXT, revision INTEGER NOT NULL DEFAULT 0);
CREATE TABLE project_runtime_setting_receipts (
    project_id TEXT NOT NULL, actor_id TEXT NOT NULL, request_id TEXT NOT NULL,
    request_json TEXT NOT NULL, result_json TEXT NOT NULL,
    PRIMARY KEY (project_id, actor_id, request_id)
  );
CREATE TABLE guidance_entries (
  guidance_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  kind TEXT NOT NULL CHECK (kind IN ('context', 'requirement', 'constraint', 'convention', 'workflow', 'quality_bar')),
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL,
  confirmation_summary TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, position),
  UNIQUE(project_id, kind, content_hash)
);
CREATE TABLE guidance_revisions (
  revision_id TEXT PRIMARY KEY,
  guidance_id TEXT NOT NULL REFERENCES guidance_entries(guidance_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('context', 'requirement', 'constraint', 'convention', 'workflow', 'quality_bar')),
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  changed_by TEXT NOT NULL,
  change_kind TEXT NOT NULL CHECK (change_kind IN ('created', 'edited', 'deactivated', 'restored')),
  confirmation_summary TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(guidance_id, revision)
);
CREATE TABLE project_guidance_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO project_guidance_replica_state VALUES(1,'cd60b5eb8557266e10ef5833c442d9cc',0,0);
CREATE TABLE project_guidance_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE project_guidance_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE project_guidance_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE project_guidance_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE project_guidance_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE acceptance_subjects (
    subject_no INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
    provider_id TEXT NOT NULL,
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (project_id, provider_id, subject_kind, subject_id)
  );
INSERT INTO acceptance_subjects VALUES(1,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','ADOPTION','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(2,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','AUTO-CONNECT','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(3,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','CORE','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(4,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','DESKTOP','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(5,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','DOCS','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(6,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','GRAPH','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(7,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','INTERFACES','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(8,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','MIXED-OWNER','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(9,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','OLD-HUMAN','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(10,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','OLD-POLICY','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(11,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','OLD-RISK','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(12,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','ONBOARDING','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(13,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','PLATFORM','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(14,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','RELEASE','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(15,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','V1','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(16,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','WEB','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_subjects VALUES(17,'goalboard-v1-demo','1bb0edb2-133e-4ec8-a8aa-f6461b1ba891','goal','WORKSPACE','2026-10-04T20:13:22.280Z');
CREATE TABLE acceptance_requirements (
    seq INTEGER PRIMARY KEY,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    requirement_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    statement TEXT NOT NULL,
    expected TEXT,
    part TEXT,
    requires_person INTEGER NOT NULL,
    withdrawn INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL,
    by_person INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (subject_no, requirement_id, version)
  );
INSERT INTO acceptance_requirements VALUES(1,1,'ADOPTION-C1',1,'首次用户能独立完成一次从安装到推进的闭环','首次使用走查无阻断步骤',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(2,1,'imported-policy:ADOPTION',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(3,2,'AUTO-CONNECT-C1',1,'新对话无需确认就进入历史项目','进入历史目录后直接显示最近项目',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(4,2,'imported-policy:AUTO-CONNECT',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(5,3,'CORE-C1',1,'工作从开始到证据和复核形成完整记录','生命周期自动化测试通过',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(6,3,'imported-policy:CORE',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(7,4,'DESKTOP-C1',1,'桌面端三栏在宽屏下形成完整工作闭环','Goal 选择、Focus 与 Runtime 归属保持同步',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(8,4,'imported-policy:DESKTOP',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(9,5,'DOCS-C1',1,'README 清楚表达痛点、边界、闭环与多种使用方式','目标用户能准确复述产品独特机制',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(10,5,'imported-policy:DOCS',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(11,6,'GRAPH-C1',1,'复杂网络中的关系方向和阻塞节点可以直接辨认','12 Goal 演示网络在桌面宽度下可读',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(12,6,'imported-policy:GRAPH',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(13,7,'INTERFACES-C1',1,'不同入口读取到一致的可做工作和占用状态','跨入口自动化测试通过',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(14,7,'imported-policy:INTERFACES',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(15,8,'MIXED-C1',1,'结果确实可读','打开实际结果',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(16,8,'imported-policy:MIXED-OWNER',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(17,9,'OLD-HUMAN-C1',1,'用户亲自核对付款体验','用户亲自核对付款体验',NULL,1,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(18,9,'imported-policy:OLD-HUMAN',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(19,10,'OLD-POLICY-C1',1,'实际付款成功','实际付款成功',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(20,10,'imported-policy:OLD-POLICY',1,'用户明确要求完成前亲自验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(21,11,'OLD-RISK-C1',1,'结果可以打开','结果可以打开',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(22,11,'imported-policy:OLD-RISK',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(23,12,'ONBOARDING-C1',1,'首次用户无需外部讲解即可推进第一条 Goal','首次体验测试完成一条可执行 Goal',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(24,12,'imported-policy:ONBOARDING',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(25,13,'PLATFORM-C1',1,'不同 Runtime 读取到一致的 Goal 状态与完成依据','跨入口一致性测试通过',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(26,13,'imported-policy:PLATFORM',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(27,14,'RELEASE-C1',1,'安装、接入和重启提示可以按公开步骤重复完成','全新安装端到端验证通过',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(28,14,'imported-policy:RELEASE',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(29,15,'V1-C1',1,'第一次使用的人能从首屏看懂目标、下一步和阻塞','首次使用者无需阅读协议即可正确复述',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(30,15,'imported-policy:V1',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(31,16,'WEB-C1',1,'桌面和移动端关键信息清楚可用','视觉、响应式和可访问性 QA 通过',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(32,16,'imported-policy:WEB',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(33,17,'WORKSPACE-C1',1,'用户不切窗口即可从 Goal 进入对应 Runtime','桌面主工作流可完成并保持 Goal 绑定',NULL,0,0,0,0,'migration:36','2026-10-04T20:13:22.280Z');
INSERT INTO acceptance_requirements VALUES(34,17,'imported-policy:WORKSPACE',1,'本项目完成必须由用户验收',NULL,NULL,1,0,1,0,'migration:36','2026-10-04T20:13:22.280Z');
CREATE TABLE acceptance_deliveries (
    seq INTEGER PRIMARY KEY,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    round INTEGER NOT NULL,
    version TEXT NOT NULL,
    summary TEXT,
    touches_json TEXT CHECK (touches_json IS NULL OR (json_valid(touches_json) AND json_type(touches_json) = 'array')),
    made_in_session TEXT,
    made_in_run TEXT,
    actor_id TEXT NOT NULL,
    delivered_at TEXT NOT NULL,
    UNIQUE (subject_no, round),
    UNIQUE (subject_no, version)
  );
INSERT INTO acceptance_deliveries VALUES(1,8,1,'goal-event:gevt-75b666e9-56d7-4929-b6d0-7474b5937be3',NULL,NULL,NULL,NULL,'mixed-runtime','2026-09-10T07:29:38.103Z');
CREATE TABLE acceptance_checks (
    seq INTEGER PRIMARY KEY,
    check_id TEXT NOT NULL UNIQUE,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    clock INTEGER NOT NULL,
    requirement_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    round INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('engineering', 'hands_on')),
    verdict TEXT NOT NULL CHECK (verdict IN ('supports', 'contradicts')),
    tier TEXT NOT NULL CHECK (tier IN ('self_reported', 'peer_reviewed', 'machine_checked')),
    gap TEXT CHECK (gap IS NULL OR gap IN ('evidence_missing', 'evidence_stale', 'wrong_object', 'evidence_unreadable', 'check_failed')),
    checked_version TEXT NOT NULL,
    method TEXT NOT NULL,
    observed TEXT NOT NULL,
    evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array'),
    reporter_session TEXT,
    actor_id TEXT NOT NULL,
    reported_at TEXT NOT NULL,
    CHECK (tier = 'self_reported' OR (gap IS NULL AND json_array_length(evidence_json) > 0 AND reporter_session IS NOT NULL AND length(trim(reporter_session)) > 0))
  );
INSERT INTO acceptance_checks VALUES(1,'goal-check:080a315afb7a636c16fbaa249c2bc48c30b67681fd61d97e89d01ac3228fbc26',8,49,'MIXED-C1',1,1,'engineering','supports','self_reported',NULL,'goal-event:gevt-75b666e9-56d7-4929-b6d0-7474b5937be3','（Goals 的报告没有写核对方法）','（Goals 的报告没有写看到了什么）','[]',NULL,'mixed-runtime','2026-09-10T07:29:38.103Z');
CREATE TABLE acceptance_decisions (
    seq INTEGER PRIMARY KEY,
    decision_id TEXT NOT NULL,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    clock INTEGER NOT NULL,
    requirement_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    stands_round INTEGER NOT NULL,
    version TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('accepted', 'returned')),
    note TEXT,
    origin TEXT NOT NULL CHECK (origin IN ('trusted_decision')),
    origin_ref TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    UNIQUE (decision_id, requirement_id)
  );
INSERT INTO acceptance_decisions VALUES(1,'gedec-97ffa149-4a53-4ae0-b46d-be5d90c43685',8,51,'imported-policy:MIXED-OWNER',1,1,'goal-event:gevt-75b666e9-56d7-4929-b6d0-7474b5937be3','accepted',NULL,'trusted_decision','gedec-97ffa149-4a53-4ae0-b46d-be5d90c43685','existing-user','2026-09-10T08:10:41.750Z');
CREATE TABLE acceptance_sync_resolving (marker INTEGER PRIMARY KEY CHECK (marker = 1));
CREATE TABLE acceptance_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO acceptance_replica_state VALUES(1,'f334fd64e0c7e9a34d06d7d108895740',0,0);
CREATE TABLE acceptance_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE acceptance_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE acceptance_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE acceptance_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE acceptance_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE acceptance_criteria (
    criterion_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    statement TEXT NOT NULL,
    decision_method TEXT NOT NULL,
    pass_condition TEXT NOT NULL,
    target_json TEXT,
    required_evidence_json TEXT NOT NULL DEFAULT '[]'
  );
INSERT INTO acceptance_criteria VALUES('ADOPTION-C1','ADOPTION','首次用户能独立完成一次从安装到推进的闭环','inspection','首次使用走查无阻断步骤',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('AUTO-CONNECT-C1','AUTO-CONNECT','新对话无需确认就进入历史项目','inspection','进入历史目录后直接显示最近项目',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('CORE-C1','CORE','工作从开始到证据和复核形成完整记录','automated_check','生命周期自动化测试通过',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('DESKTOP-C1','DESKTOP','桌面端三栏在宽屏下形成完整工作闭环','inspection','Goal 选择、Focus 与 Runtime 归属保持同步',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('DOCS-C1','DOCS','README 清楚表达痛点、边界、闭环与多种使用方式','inspection','目标用户能准确复述产品独特机制',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('GRAPH-C1','GRAPH','复杂网络中的关系方向和阻塞节点可以直接辨认','inspection','12 Goal 演示网络在桌面宽度下可读',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('INTERFACES-C1','INTERFACES','不同入口读取到一致的可做工作和占用状态','automated_check','跨入口自动化测试通过',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('MIXED-C1','MIXED-OWNER','结果确实可读','inspection','打开实际结果',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('OLD-HUMAN-C1','OLD-HUMAN','用户亲自核对付款体验','human_decision','用户亲自核对付款体验',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('OLD-POLICY-C1','OLD-POLICY','实际付款成功','inspection','实际付款成功',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('OLD-RISK-C1','OLD-RISK','结果可以打开','inspection','结果可以打开',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('ONBOARDING-C1','ONBOARDING','首次用户无需外部讲解即可推进第一条 Goal','inspection','首次体验测试完成一条可执行 Goal',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('PLATFORM-C1','PLATFORM','不同 Runtime 读取到一致的 Goal 状态与完成依据','automated_check','跨入口一致性测试通过',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('RELEASE-C1','RELEASE','安装、接入和重启提示可以按公开步骤重复完成','automated_check','全新安装端到端验证通过',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('V1-C1','V1','第一次使用的人能从首屏看懂目标、下一步和阻塞','inspection','首次使用者无需阅读协议即可正确复述',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('WEB-C1','WEB','桌面和移动端关键信息清楚可用','inspection','视觉、响应式和可访问性 QA 通过',NULL,'[]');
INSERT INTO acceptance_criteria VALUES('WORKSPACE-C1','WORKSPACE','用户不切窗口即可从 Goal 进入对应 Runtime','inspection','桌面主工作流可完成并保持 Goal 绑定',NULL,'[]');
CREATE TABLE goal_trash_relation_records (
    trash_record_id TEXT NOT NULL REFERENCES goal_trash_records(trash_record_id) ON DELETE CASCADE,
    relation_id TEXT NOT NULL REFERENCES goal_relations(relation_id) ON DELETE CASCADE,
    prior_state TEXT NOT NULL CHECK (prior_state = 'active'),
    deactivated_at TEXT NOT NULL,
    restored_at TEXT,
    PRIMARY KEY (trash_record_id, relation_id)
  );
CREATE TABLE sync_10e5df2f041716900b0b9f1d7dab_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_state VALUES(1,'6419f57696f57204e48ea7bbd9c34b83',0,0);
CREATE TABLE sync_10e5df2f041716900b0b9f1d7dab_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_10e5df2f041716900b0b9f1d7dab_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_10e5df2f041716900b0b9f1d7dab_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_10e5df2f041716900b0b9f1d7dab_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_10e5df2f041716900b0b9f1d7dab_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_10e5df2f041716900b0b9f1d7dab_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_10e5df2f041716900b0b9f1d7dab_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_context VALUES(1,NULL);
CREATE TABLE schedule_conversation_tasks (
      task_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      instructions TEXT NOT NULL,
      hour INTEGER NOT NULL,
      minute INTEGER NOT NULL,
      notify_important INTEGER NOT NULL CHECK (notify_important IN (0, 1)),
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      unread INTEGER NOT NULL CHECK (unread IN (0, 1)),
      job_id TEXT,
      last_run_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      repeat TEXT NOT NULL DEFAULT 'daily',
      run_at TEXT,
      subject_kind TEXT,
      subject_id TEXT
    );
CREATE TABLE schedule_conversation_turns (
      turn_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('user', 'assistant', 'system')),
      text TEXT NOT NULL,
      important INTEGER NOT NULL CHECK (important IN (0, 1)),
      created_at TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES schedule_conversation_tasks(task_id)
    );
CREATE TABLE sync_25a8ae761df2139b5bf49065902f_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO sync_25a8ae761df2139b5bf49065902f_replica_state VALUES(1,'2cb06ba030972463f358bd3dfe0c634b',0,0);
CREATE TABLE sync_25a8ae761df2139b5bf49065902f_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_25a8ae761df2139b5bf49065902f_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_25a8ae761df2139b5bf49065902f_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_25a8ae761df2139b5bf49065902f_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_25a8ae761df2139b5bf49065902f_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_25a8ae761df2139b5bf49065902f_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_25a8ae761df2139b5bf49065902f_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
INSERT INTO sync_25a8ae761df2139b5bf49065902f_context VALUES(1,NULL);
CREATE TABLE sync_8443e8fac51a4437697f7ff8576e_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO sync_8443e8fac51a4437697f7ff8576e_replica_state VALUES(1,'918ca8165fe54a79e510ec1abbb8c586',0,0);
CREATE TABLE sync_8443e8fac51a4437697f7ff8576e_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_8443e8fac51a4437697f7ff8576e_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_8443e8fac51a4437697f7ff8576e_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_8443e8fac51a4437697f7ff8576e_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_8443e8fac51a4437697f7ff8576e_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_8443e8fac51a4437697f7ff8576e_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_8443e8fac51a4437697f7ff8576e_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
INSERT INTO sync_8443e8fac51a4437697f7ff8576e_context VALUES(1,NULL);
CREATE TABLE sync_a497a71345c377679586e3a78983_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO sync_a497a71345c377679586e3a78983_replica_state VALUES(1,'527d2633c2aa0cc95760a1ccdfa806e3',0,0);
CREATE TABLE sync_a497a71345c377679586e3a78983_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_a497a71345c377679586e3a78983_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_a497a71345c377679586e3a78983_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_a497a71345c377679586e3a78983_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_a497a71345c377679586e3a78983_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_a497a71345c377679586e3a78983_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_a497a71345c377679586e3a78983_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
INSERT INTO sync_a497a71345c377679586e3a78983_context VALUES(1,NULL);
CREATE TABLE sync_deb6de91d94caad3d5d8deb22632_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_state VALUES(1,'449c22057f39b038e92b844e2b4ad713',0,0);
CREATE TABLE sync_deb6de91d94caad3d5d8deb22632_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_deb6de91d94caad3d5d8deb22632_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_deb6de91d94caad3d5d8deb22632_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_deb6de91d94caad3d5d8deb22632_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_deb6de91d94caad3d5d8deb22632_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_deb6de91d94caad3d5d8deb22632_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_deb6de91d94caad3d5d8deb22632_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
INSERT INTO sync_deb6de91d94caad3d5d8deb22632_context VALUES(1,NULL);
CREATE TABLE sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state VALUES(1,'0ed4c12afb4a2dc903a915101ac4aba7',0,0);
CREATE TABLE sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_fe960bdda7f1f02f1c6e05d1fbbf_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_fe960bdda7f1f02f1c6e05d1fbbf_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_context VALUES(1,NULL);
CREATE TABLE risk_links (
      risk_id TEXT NOT NULL REFERENCES risk_items(risk_id) ON DELETE CASCADE,
      subject_kind TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      added_by TEXT NOT NULL,
      added_at TEXT NOT NULL,
      PRIMARY KEY (risk_id, subject_kind, subject_id)
    );
CREATE TABLE risk_events (
      event_id TEXT PRIMARY KEY,
      risk_id TEXT NOT NULL REFERENCES risk_items(risk_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('created', 'updated', 'status', 'note', 'linked', 'unlinked')),
      detail_json TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      at TEXT NOT NULL
    );
CREATE TABLE surface_corrections_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO surface_corrections_replica_state VALUES(1,'3c41829c8156d535f31fc3bf9267dcd2',0,0);
CREATE TABLE surface_corrections_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE surface_corrections_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE surface_corrections_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE surface_corrections_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE surface_corrections_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE attention_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO attention_replica_state VALUES(1,'5741edf3744dda9478cd24ce7f9e6203',0,0);
CREATE TABLE attention_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE attention_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE attention_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE attention_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE attention_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE risk_editor_versions (risk_id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_47ab0a2905b410a4f9874864f8e8_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE sync_47ab0a2905b410a4f9874864f8e8_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
INSERT INTO sync_47ab0a2905b410a4f9874864f8e8_context VALUES(1,'molis-work-v1-demo');
CREATE TABLE sync_47ab0a2905b410a4f9874864f8e8_replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
CREATE TABLE sync_47ab0a2905b410a4f9874864f8e8_replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_47ab0a2905b410a4f9874864f8e8_replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE sync_47ab0a2905b410a4f9874864f8e8_replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
CREATE TABLE sync_47ab0a2905b410a4f9874864f8e8_replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
CREATE TABLE sync_47ab0a2905b410a4f9874864f8e8_replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
INSERT INTO sync_47ab0a2905b410a4f9874864f8e8_replica_state VALUES(1,'e6bfa7703906c01a7160905510905f00',0,0);
CREATE TABLE boards (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          active_goal_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
INSERT INTO boards VALUES(1,'V1','2026-09-10T07:03:28.489Z','2026-09-10T07:03:28.555Z');
CREATE TABLE goals (
    goal_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    outcome TEXT NOT NULL,
    why TEXT NOT NULL,
    business_logic TEXT NOT NULL,
    in_scope_json TEXT NOT NULL DEFAULT '[]',
    out_of_scope_json TEXT NOT NULL DEFAULT '[]',
    constraints_json TEXT NOT NULL DEFAULT '[]',
    required_inputs_json TEXT NOT NULL DEFAULT '[]',
    promised_outputs_json TEXT NOT NULL DEFAULT '[]',
    decomposition_review_json TEXT,
    definition_state TEXT NOT NULL CHECK (definition_state IN ('draft', 'accepted')),
    decomposition_state TEXT NOT NULL CHECK (decomposition_state IN ('abstract', 'frontier_open', 'closed_leaf', 'closed_compound')),
    validity_state TEXT NOT NULL CHECK (validity_state IN ('valid', 'needs_revalidation', 'invalidated')),
    fulfillment_state TEXT NOT NULL CHECK (fulfillment_state IN ('unmet', 'satisfied')),
    trashed_at TEXT,
    trashed_by TEXT,
    archived_at TEXT,
    archived_by TEXT,
    priority INTEGER NOT NULL DEFAULT 0,
    accepted_by TEXT,
    accepted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
INSERT INTO goals VALUES('ADOPTION','让第一次接入从安装走到真实推进','新用户从 README、安装和首次打开一路走到推进第一条 Goal','只把程序装上不等于用户已经理解产品，更不等于完成第一次有效使用','公开文档先解释适用场景，再引导安装、连接 Runtime、选择项目并推进一条可执行 Goal。','[]','[]','[]','[]','[]',NULL,'accepted','closed_compound','valid','unmet',NULL,NULL,NULL,NULL,92,'demo-user','2026-09-10T07:03:28.505Z','2026-09-10T07:03:28.505Z','2026-09-10T07:03:28.505Z');
INSERT INTO goals VALUES('AUTO-CONNECT','自动替用户选择最近使用的项目','新对话少做一次项目确认','早期方案希望用历史目录记录缩短首次连接步骤','新对话进入一个以前使用过的目录时，系统直接连接最近的项目，不再询问用户。这个方案可能选错项目，因此已经移入回收站，当前产品只展示候选并让用户决定。','[]','[]','[]','[]','[]',NULL,'accepted','closed_leaf','valid','unmet','2026-09-10T07:03:28.538Z','demo-user',NULL,NULL,10,'demo-user','2026-09-10T07:03:28.509Z','2026-09-10T07:03:28.509Z','2026-09-10T07:03:28.538Z');
INSERT INTO goals VALUES('CORE','让每项工作都有可信的完成依据','用户能看到一项工作何时开始、做出了什么，以及为什么可以算完成','只有进度标签而没有结果、证据和复核，用户仍然无法相信工作真的完成了','Runtime 选择一项已经准备好的工作并标记开始；完成后提交对应验收条件的证据，必要复核通过后，这项工作才会显示为已完成。','[]','[]','[]','[]','[]',NULL,'accepted','closed_leaf','valid','satisfied',NULL,NULL,NULL,NULL,90,'demo-user','2026-09-10T07:03:28.505Z','2026-09-10T07:03:28.505Z','2026-09-10T07:03:28.550Z');
INSERT INTO goals VALUES('DESKTOP','把 Molis Work 作为不切窗口的主工作站','用户在桌面端同时看到 Goal、下一步、完成要求和强绑定的 Runtime','工作在 AI 对话里推进、状态在另一个页面查看，会增加切换成本并削弱人的掌控感','桌面端复用网页事实和 Runtime 能力，将全局控制放进 TitleBar，并为 List、Focus 与 Runtime 保留连续三栏。','[]','[]','[]','[]','[]',NULL,'accepted','closed_leaf','valid','unmet',NULL,NULL,NULL,NULL,74,'demo-user','2026-09-10T07:03:28.507Z','2026-09-10T07:03:28.507Z','2026-09-10T07:03:28.507Z');
INSERT INTO goals VALUES('DOCS','让用户从 README 进入正确的使用方式','用户先理解长程任务为何会跑偏，再看到 Molis Work 的闭环、桌面端和 Runtime 伴随方式','功能清单无法建立需求感，也无法解释 Molis Work 与 Agent Orchestration 的边界','README 用痛点、核心思路和完整演示组织内容；截图来自 Mock 项目的真实网页与桌面页面。','[]','[]','[]','[]','[]',NULL,'accepted','closed_leaf','valid','unmet',NULL,NULL,NULL,NULL,56,'demo-user','2026-09-10T07:03:28.509Z','2026-09-10T07:03:28.509Z','2026-09-10T07:03:28.509Z');
INSERT INTO goals VALUES('GRAPH','让复杂 Goal 关系仍然一眼可读','父子层级、前置依赖和当前焦点在复杂网络中仍有清楚的方向与落点','列表适合顺序浏览，但复杂 Goal 的多层结构和跨分支依赖会在列表里变得难以判断','用户在 List 与 Graph 之间切换；Graph 只读取真实父子和依赖关系，以节点、分区和有向连线呈现。','[]','[]','[]','[]','[]',NULL,'accepted','closed_leaf','valid','unmet',NULL,NULL,NULL,NULL,76,'demo-user','2026-09-10T07:03:28.507Z','2026-09-10T07:03:28.507Z','2026-09-10T07:03:28.507Z');
INSERT INTO goals VALUES('INTERFACES','让不同 AI 对话看到同一项目进度','用户换一个 Runtime 或新开对话后，仍能找到同一个项目的目标、进度和未完成工作','如果每个入口各自记录状态，用户换一次对话就要重新解释整个项目','用户在当前对话明确选择项目后继续推进；其他 Runtime 也通过 Molis Work 读取和更新同一份项目事实，不会各自维护一套进度。','[]','[]','[]','[]','[]',NULL,'accepted','closed_leaf','valid','unmet',NULL,NULL,NULL,NULL,80,'demo-user','2026-09-10T07:03:28.506Z','2026-09-10T07:03:28.506Z','2026-09-10T07:03:28.506Z');
INSERT INTO goals VALUES('MIXED-OWNER','已有事件 owner 的旧要求','真实结果继续有效','旧 criterion 已有真实事件支持','单向迁移不得丢弃它','[]','[]','[]','[]','[]',NULL,'draft','abstract','valid','unmet',NULL,NULL,NULL,NULL,0,NULL,NULL,'2026-09-10T07:29:38.098Z','2026-09-10T07:29:38.098Z');
INSERT INTO goals VALUES('OLD-HUMAN','历史迁移场景 OLD-HUMAN','用户亲自核对付款体验','保留已有明确约定','单向升级后要求和责任仍须可读可改','[]','[]','[]','[]','[]',NULL,'draft','abstract','valid','unmet',NULL,NULL,NULL,NULL,0,NULL,NULL,'2026-09-10T07:03:28.560Z','2026-09-10T07:03:28.560Z');
INSERT INTO goals VALUES('OLD-POLICY','历史迁移场景 OLD-POLICY','实际付款成功','保留已有明确约定','单向升级后要求和责任仍须可读可改','[]','[]','[]','[]','[]',NULL,'draft','abstract','valid','unmet',NULL,NULL,NULL,NULL,0,NULL,NULL,'2026-09-10T07:03:28.560Z','2026-09-10T07:03:28.560Z');
INSERT INTO goals VALUES('OLD-RISK','历史迁移场景 OLD-RISK','结果可以打开','保留已有明确约定','单向升级后要求和责任仍须可读可改','[]','[]','[]','[]','[]',NULL,'draft','abstract','valid','unmet',NULL,NULL,NULL,NULL,0,NULL,NULL,'2026-09-10T07:03:28.561Z','2026-09-10T07:03:28.561Z');
INSERT INTO goals VALUES('ONBOARDING','让用户第一次打开就完成有效操作','用户首次进入后能选择项目、找到可做 Goal，并理解 Runtime 为什么绑定到它','展示很多功能不等于用户知道第一步做什么，首屏需要直接引向一次有效推进','首次体验使用一份明确标记的 Mock 项目，沿着可做 Goal、下一步与 Runtime 归属完成一轮引导。','[]','[]','[]','[]','[]',NULL,'accepted','closed_leaf','valid','unmet',NULL,NULL,NULL,NULL,58,'demo-user','2026-09-10T07:03:28.508Z','2026-09-10T07:03:28.508Z','2026-09-10T07:03:28.508Z');
INSERT INTO goals VALUES('PLATFORM','让项目事实成为不同 Runtime 的共同底座','不同 AI、会话和工具读取同一份 Goal、关系、决定、进度与完成依据','长程任务最容易在切换对话和 Runtime 后失去共同上下文','Molis Work 保存项目事实；Runtime 只负责读取可做项、执行工作并提交结果，不在各自会话里维护另一套项目记忆。','[]','[]','[]','[]','[]',NULL,'accepted','closed_compound','valid','unmet',NULL,NULL,NULL,NULL,96,'demo-user','2026-09-10T07:03:28.490Z','2026-09-10T07:03:28.490Z','2026-09-10T07:03:28.490Z');
INSERT INTO goals VALUES('RELEASE','让新用户安装后知道下一步怎么开始','用户完成安装后知道如何启动页面、连接正在使用的 Runtime，以及为什么需要新开会话','安装成功但不知道服务是否常驻、工具何时生效或下一步说什么，仍然会被理解成产品不可用','安装只放置 Molis Work 自己的程序，不偷偷修改项目或 Runtime；用户随后显式启用常驻服务、预览并确认 Runtime 接入，再在新会话中选择或创建项目开始使用。','[]','[]','[]','[]','[]',NULL,'draft','abstract','valid','unmet',NULL,NULL,NULL,NULL,60,NULL,NULL,'2026-09-10T07:03:28.508Z','2026-09-10T07:03:28.508Z');
INSERT INTO goals VALUES('V1','让第一次使用的人顺利完成一轮目标协作','用户能把一个模糊想法变成清楚的目标树，并知道下一步、阻塞和完成依据','AI 对话结束后容易丢失目标、决定和进度，新用户尤其难判断该从哪里继续','用户先在当前对话说明想做什么，Runtime 通过提问整理目标并请用户确认；确认后，当前或后续 Runtime 从可做项中选择工作，提交结果和证据，Molis Work 持续保存共同进度。','[]','[]','[]','[]','[]',NULL,'accepted','closed_compound','valid','unmet',NULL,NULL,NULL,NULL,100,'demo-user','2026-09-10T07:03:28.489Z','2026-09-10T07:03:28.489Z','2026-09-10T07:03:28.489Z');
INSERT INTO goals VALUES('WEB','让用户打开页面就看懂目标和下一步','用户不用理解内部协议，也能看出项目要解决什么、当前进展、谁该做什么和为什么被阻塞','底层规则正确并不代表产品容易理解；信息组织混乱会让用户放弃继续使用','用户打开项目后先看到目标树和当前目标，再按结果、完成标准、推进情况、风险和历史阅读；搜索、状态筛选和待决定事项都放在统一导航中。','[]','[]','[]','[]','[]',NULL,'accepted','closed_leaf','valid','unmet',NULL,NULL,NULL,NULL,70,'demo-user','2026-09-10T07:03:28.507Z','2026-09-10T07:03:28.507Z','2026-09-10T07:03:28.507Z');
INSERT INTO goals VALUES('WORKSPACE','让人能在同一工作台看清并推进 Goal','用户在一个窗口里查看 Goal Tree、Focus、Graph 和 Goal-bound Runtime','频繁切换页面、终端和 AI 对话会打断判断，也让 Goal 与执行 Session 脱节','桌面端把 Goal 导航、当前工作和 Runtime 组合成连续工作面；网页保留同一份项目事实与独立访问方式。','[]','[]','[]','[]','[]',NULL,'accepted','closed_compound','valid','unmet',NULL,NULL,NULL,NULL,94,'demo-user','2026-09-10T07:03:28.504Z','2026-09-10T07:03:28.504Z','2026-09-10T07:03:28.504Z');
CREATE TABLE goal_relations (
    relation_id TEXT PRIMARY KEY,
    from_goal_id TEXT NOT NULL REFERENCES goals(goal_id),
    to_goal_id TEXT NOT NULL REFERENCES goals(goal_id),
    type TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('proposed', 'active', 'inactive')),
    reason TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    deactivated_at TEXT
  );
INSERT INTO goal_relations VALUES('relation-26184b19-74b6-4509-a239-b2c3d9ef3b67','DOCS','ONBOARDING','depends_on','active','README 的演示必须来自已经走通的首次体验','demo-user','2026-09-10T07:03:28.530Z',NULL);
INSERT INTO goal_relations VALUES('relation-341fe1f6-94a5-4b9d-96d8-1481878e7570','ONBOARDING','RELEASE','depends_on','active','首次体验需要建立在可重复的安装与接入路径上','demo-user','2026-09-10T07:03:28.530Z',NULL);
INSERT INTO goal_relations VALUES('relation-3db70bd7-947c-44d4-b92f-7c794331177d','INTERFACES','CORE','depends_on','active','共享项目进度前，必须先保证每项工作的状态和完成依据可靠','demo-user','2026-09-10T07:03:28.528Z',NULL);
INSERT INTO goal_relations VALUES('relation-46303826-25b2-4b8e-ad5e-b76617d90fc9','PLATFORM','V1','part_of','active','共同组成第一次完整的 Molis Work 使用体验','demo-user','2026-09-10T07:03:28.510Z',NULL);
INSERT INTO goal_relations VALUES('relation-4814cf00-c15c-4d86-b625-15f7c60df9b7','ADOPTION','V1','part_of','active','共同组成第一次完整的 Molis Work 使用体验','demo-user','2026-09-10T07:03:28.513Z',NULL);
INSERT INTO goal_relations VALUES('relation-5e6401d7-b1dc-4a94-8c53-f04539921f6a','DESKTOP','CORE','depends_on','active','桌面工作站必须先建立可靠的 Goal 状态与完成依据','demo-user','2026-09-10T07:03:28.530Z',NULL);
INSERT INTO goal_relations VALUES('relation-6b87504f-8ad9-49a9-acc4-4d75f39eea1d','GRAPH','INTERFACES','depends_on','active','关系图必须读取不同 Runtime 共享的同一份 Goal 关系事实','demo-user','2026-09-10T07:03:28.529Z',NULL);
INSERT INTO goal_relations VALUES('relation-730b96da-261b-4736-9788-7f8f89edcf64','GRAPH','WORKSPACE','part_of','active','在 Mock 项目中形成可追溯的产品目标层级','demo-user','2026-09-10T07:03:28.525Z',NULL);
INSERT INTO goal_relations VALUES('relation-8217b2ac-8515-4f15-82de-c772e6c97a23','WEB','WORKSPACE','part_of','active','在 Mock 项目中形成可追溯的产品目标层级','demo-user','2026-09-10T07:03:28.524Z',NULL);
INSERT INTO goal_relations VALUES('relation-9410d190-8f63-466a-8797-14efb68c326d','CORE','PLATFORM','part_of','active','在 Mock 项目中形成可追溯的产品目标层级','demo-user','2026-09-10T07:03:28.514Z',NULL);
INSERT INTO goal_relations VALUES('relation-a2944b01-48f2-43a4-8215-bb3d5165fec8','WEB','INTERFACES','depends_on','active','页面显示必须和不同 Runtime 看到的项目进度一致','demo-user','2026-09-10T07:03:28.529Z',NULL);
INSERT INTO goal_relations VALUES('relation-d0cedc75-3cc4-4977-a253-247efa2b82fb','WORKSPACE','V1','part_of','active','共同组成第一次完整的 Molis Work 使用体验','demo-user','2026-09-10T07:03:28.512Z',NULL);
INSERT INTO goal_relations VALUES('relation-e62c0749-b7fe-4bd9-9669-e0063c9b289d','ONBOARDING','ADOPTION','part_of','active','在 Mock 项目中形成可追溯的产品目标层级','demo-user','2026-09-10T07:03:28.527Z',NULL);
INSERT INTO goal_relations VALUES('relation-e744e983-eef6-4ea8-ad99-96cd1b73b248','INTERFACES','PLATFORM','part_of','active','在 Mock 项目中形成可追溯的产品目标层级','demo-user','2026-09-10T07:03:28.515Z',NULL);
INSERT INTO goal_relations VALUES('relation-ecd7a888-4fdb-4ff5-8aeb-22b195aa8a45','RELEASE','ADOPTION','part_of','active','在 Mock 项目中形成可追溯的产品目标层级','demo-user','2026-09-10T07:03:28.527Z',NULL);
INSERT INTO goal_relations VALUES('relation-f5af7868-c03c-4486-975b-01f92da14355','DESKTOP','WORKSPACE','part_of','active','在 Mock 项目中形成可追溯的产品目标层级','demo-user','2026-09-10T07:03:28.526Z',NULL);
INSERT INTO goal_relations VALUES('relation-fd86817a-3c4e-41b0-8311-a2c55b7daaed','DOCS','ADOPTION','part_of','active','在 Mock 项目中形成可追溯的产品目标层级','demo-user','2026-09-10T07:03:28.528Z',NULL);
CREATE TABLE goal_trash_records (
    trash_record_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    trashed_at TEXT NOT NULL,
    trashed_by TEXT NOT NULL,
    trash_reason TEXT NOT NULL,
    restored_at TEXT,
    restored_by TEXT,
    restore_reason TEXT
  );
INSERT INTO goal_trash_records VALUES('trash-c5c4a4b4-7cc5-45b5-94a4-dcd93556680b','AUTO-CONNECT','2026-09-10T07:03:28.538Z','demo-user','这会替用户猜项目；当前方案只展示历史候选，并再次询问用户',NULL,NULL,NULL);
CREATE TABLE input_bindings (
    binding_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id),
    input_name TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    source_edge_key TEXT,
    snapshot_digest TEXT,
    state TEXT NOT NULL CHECK (state IN ('proposed', 'confirmed', 'inactive')),
    reason TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
CREATE TABLE goal_event_configs (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    current_version INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    PRIMARY KEY (goal_id)
  );
INSERT INTO goal_event_configs VALUES('MIXED-OWNER',1,'2026-09-10T07:29:38.102Z','mixed-runtime');
CREATE TABLE goal_event_config_versions (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    config_event_id TEXT NOT NULL,
    PRIMARY KEY (goal_id, version)
  );
INSERT INTO goal_event_config_versions VALUES('MIXED-OWNER',1,'mixed-runtime','2026-09-10T07:29:38.102Z','gevt-a47aa75e-722e-41ac-8896-e59373c12681');
CREATE TABLE goal_event_types (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    type_id TEXT NOT NULL,
    type_version INTEGER NOT NULL,
    name TEXT NOT NULL,
    purpose TEXT NOT NULL,
    semantic_family TEXT,
    source_json TEXT NOT NULL,
    fields_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_in_config_version INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    PRIMARY KEY (goal_id, type_id, type_version)
  );
INSERT INTO goal_event_types VALUES('MIXED-OWNER','check',1,'实际核对','保留真实支持',NULL,'{"kind":"local","label":"当前 Goal 局部定义"}','[{"field_id":"result","name":"结果","purpose":"核对结果","format":"text","required":true,"source":{"kind":"local"}}]','2026-09-10T07:29:38.102Z',1,'mixed-runtime');
CREATE TABLE goal_event_requirement_bindings (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    type_id TEXT NOT NULL,
    requirement_id TEXT NOT NULL,
    created_in_config_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (goal_id, type_id, requirement_id)
  );
CREATE TABLE goal_work_events (
    event_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('configuration', 'report', 'system')),
    type_id TEXT,
    type_version INTEGER,
    title TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    actor_kind TEXT,
    received_at TEXT NOT NULL,
    journal_seq INTEGER NOT NULL,
    config_version INTEGER
  );
INSERT INTO goal_work_events VALUES('gevt-51870236-d7fa-40d3-aaa8-76029c2480f4','MIXED-OWNER','system',NULL,NULL,'迁入完成阻塞：共享输入记录仍有遗漏','{"operation":"concern_opened","concern_id":"imported-risk:MIXED-OWNER:mixed-shared-risk","title":"共享输入记录仍有遗漏","statement":"共享输入记录仍有遗漏；缺失记录全部补齐","scope":{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"},"blocks_closure":true}','migration:36',NULL,'2026-10-04T20:13:22.280Z',55,NULL);
INSERT INTO goal_work_events VALUES('gevt-5927be9a-4053-479e-b471-66b9cd948102','MIXED-OWNER','system',NULL,NULL,'记录完成报告但未生效','{"operation":"closure_submitted","kind":"complete","result":"实际结果可读","reason":"保留真实人工批准，核对剩余风险","completion_applied":false,"unmet_reasons":[{"code":"event_closure.blocking_risk","message":"未解决的完成风险：交付输入尚有缺口"}],"expected_config_version":1,"expected_agreement_version":1,"config_version":1,"agreement_version":1}','existing-runtime','runtime','2026-09-10T08:10:41.753Z',52,1);
INSERT INTO goal_work_events VALUES('gevt-664088c7-88c8-4358-b8ce-6f49f5aa48ac','OLD-RISK','system',NULL,NULL,'迁入完成阻塞：付款记录存在遗漏，结果未确认','{"operation":"concern_opened","concern_id":"imported-risk:OLD-RISK:legacy-completion-risk","title":"付款记录存在遗漏，结果未确认","statement":"付款记录存在遗漏，结果未确认；全部付款记录可读取","scope":{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"},"blocks_closure":true}','migration:36',NULL,'2026-10-04T20:13:22.280Z',57,NULL);
INSERT INTO goal_work_events VALUES('gevt-75b666e9-56d7-4929-b6d0-7474b5937be3','MIXED-OWNER','report','check',1,'结果核对','{"result":"真实结果可以打开"}','mixed-runtime','runtime','2026-09-10T07:29:38.103Z',49,1);
INSERT INTO goal_work_events VALUES('gevt-a47aa75e-722e-41ac-8896-e59373c12681','MIXED-OWNER','configuration',NULL,NULL,'新增记录方式：实际核对','{"config_version":1,"types":[{"type_id":"check","version":1,"name":"实际核对","purpose":"保留真实支持","source":{"kind":"local","label":"当前 Goal 局部定义"},"fields":[{"field_id":"result","name":"结果","purpose":"核对结果","format":"text","required":true,"source":{"kind":"local"}}]}],"requirement_bindings":[],"adopted_planning":[]}','mixed-runtime','runtime','2026-09-10T07:29:38.102Z',48,1);
INSERT INTO goal_work_events VALUES('gevt-d3878186-7ae3-4167-91ee-f0b46db4bb05','MIXED-OWNER','system',NULL,NULL,'迁入完成阻塞：交付输入尚有缺口','{"operation":"concern_opened","concern_id":"imported-risk:MIXED-OWNER:approved-completion-risk","title":"交付输入尚有缺口","statement":"交付输入尚有缺口；输入全部补齐","scope":{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"},"blocks_closure":true}','migration:36',NULL,'2026-10-04T20:13:22.280Z',54,NULL);
INSERT INTO goal_work_events VALUES('gevt-f4b4a960-29b4-4e3b-861c-53a8c6501a7b','MIXED-OWNER','system',NULL,NULL,'记录用户决定','{"operation":"user_decision","decision_id":"gdec-10ae30b3-8436-48de-97a4-2b547845901b","governance_decision_id":"gedec-97ffa149-4a53-4ae0-b46d-be5d90c43685","request_id":null,"selected_option_id":null,"conclusion":"我已经核对本 Goal 的当前交付，同意满足人工验收责任；剩余输入遗漏修复后可以完成","accepts_requirements":false,"effects":[{"kind":"authorize_action","action":"complete"}],"scope":{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"},"authorized_change":null,"config_version":1,"agreement_version":1}','existing-user','user','2026-09-10T08:10:41.750Z',51,1);
INSERT INTO goal_work_events VALUES('gevt-fbcdd74a-6cf4-438b-8915-2eddc4a4cf0f','OLD-HUMAN','system',NULL,NULL,'迁入完成阻塞：共享输入记录仍有遗漏','{"operation":"concern_opened","concern_id":"imported-risk:OLD-HUMAN:mixed-shared-risk","title":"共享输入记录仍有遗漏","statement":"共享输入记录仍有遗漏；缺失记录全部补齐","scope":{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"},"blocks_closure":true}','migration:36',NULL,'2026-10-04T20:13:22.280Z',56,NULL);
CREATE TABLE goal_requirement_links (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    requirement_id TEXT NOT NULL,
    origin_json TEXT,
    created_in_config_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (goal_id, requirement_id)
  );
INSERT INTO goal_requirement_links VALUES('ADOPTION','ADOPTION-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"首次使用走查无阻断步骤"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('ADOPTION','imported-policy:ADOPTION','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('AUTO-CONNECT','AUTO-CONNECT-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"进入历史目录后直接显示最近项目"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('AUTO-CONNECT','imported-policy:AUTO-CONNECT','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('CORE','CORE-C1','{"kind":"imported_acceptance_criterion","decision_method":"automated_check","pass_condition":"生命周期自动化测试通过"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('CORE','imported-policy:CORE','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('DESKTOP','DESKTOP-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"Goal 选择、Focus 与 Runtime 归属保持同步"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('DESKTOP','imported-policy:DESKTOP','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('DOCS','DOCS-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"目标用户能准确复述产品独特机制"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('DOCS','imported-policy:DOCS','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('GRAPH','GRAPH-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"12 Goal 演示网络在桌面宽度下可读"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('GRAPH','imported-policy:GRAPH','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('INTERFACES','INTERFACES-C1','{"kind":"imported_acceptance_criterion","decision_method":"automated_check","pass_condition":"跨入口自动化测试通过"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('INTERFACES','imported-policy:INTERFACES','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('MIXED-OWNER','MIXED-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"打开实际结果"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('MIXED-OWNER','imported-policy:MIXED-OWNER','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('OLD-HUMAN','OLD-HUMAN-C1','{"kind":"imported_acceptance_criterion","decision_method":"human_decision","pass_condition":"用户亲自核对付款体验"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('OLD-HUMAN','imported-policy:OLD-HUMAN','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('OLD-POLICY','OLD-POLICY-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"实际付款成功"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('OLD-POLICY','imported-policy:OLD-POLICY','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human","legacy-explicit-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('OLD-RISK','OLD-RISK-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"结果可以打开"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('OLD-RISK','imported-policy:OLD-RISK','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('ONBOARDING','ONBOARDING-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"首次体验测试完成一条可执行 Goal"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('ONBOARDING','imported-policy:ONBOARDING','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('PLATFORM','PLATFORM-C1','{"kind":"imported_acceptance_criterion","decision_method":"automated_check","pass_condition":"跨入口一致性测试通过"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('PLATFORM','imported-policy:PLATFORM','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('RELEASE','RELEASE-C1','{"kind":"imported_acceptance_criterion","decision_method":"automated_check","pass_condition":"全新安装端到端验证通过"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('RELEASE','imported-policy:RELEASE','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('V1','V1-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"首次使用者无需阅读协议即可正确复述"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('V1','imported-policy:V1','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('WEB','WEB-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"视觉、响应式和可访问性 QA 通过"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('WEB','imported-policy:WEB','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('WORKSPACE','WORKSPACE-C1','{"kind":"imported_acceptance_criterion","decision_method":"inspection","pass_condition":"桌面主工作流可完成并保持 Goal 绑定"}',0,'2026-10-04T20:13:22.280Z');
INSERT INTO goal_requirement_links VALUES('WORKSPACE','imported-policy:WORKSPACE','{"kind":"imported_human_approval","policy_binding_ids":["mixed-project-human"]}',0,'2026-10-04T20:13:22.280Z');
CREATE TABLE goal_event_state_owners (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    owner TEXT NOT NULL CHECK (owner = 'event_work'),
    source TEXT NOT NULL CHECK (source IN ('intent', 'configuration', 'continue')),
    adopted_at TEXT NOT NULL,
    adopted_by TEXT NOT NULL,
    PRIMARY KEY (goal_id)
  );
INSERT INTO goal_event_state_owners VALUES('ADOPTION','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('AUTO-CONNECT','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('CORE','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('DESKTOP','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('DOCS','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('GRAPH','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('INTERFACES','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('MIXED-OWNER','event_work','configuration','2026-09-10T07:29:38.102Z','mixed-runtime');
INSERT INTO goal_event_state_owners VALUES('OLD-HUMAN','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('OLD-POLICY','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('OLD-RISK','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('ONBOARDING','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('PLATFORM','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('RELEASE','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('V1','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('WEB','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
INSERT INTO goal_event_state_owners VALUES('WORKSPACE','event_work','intent','2026-10-04T20:13:22.280Z','migration:36');
CREATE TABLE goal_event_agreements (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    event_id TEXT,
    PRIMARY KEY (goal_id, version)
  );
INSERT INTO goal_event_agreements VALUES('ADOPTION',1,'新用户从 README、安装和首次打开一路走到推进第一条 Goal','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('AUTO-CONNECT',1,'新对话少做一次项目确认','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('CORE',1,'用户能看到一项工作何时开始、做出了什么，以及为什么可以算完成','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('DESKTOP',1,'用户在桌面端同时看到 Goal、下一步、完成要求和强绑定的 Runtime','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('DOCS',1,'用户先理解长程任务为何会跑偏，再看到 Molis Work 的闭环、桌面端和 Runtime 伴随方式','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('GRAPH',1,'父子层级、前置依赖和当前焦点在复杂网络中仍有清楚的方向与落点','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('INTERFACES',1,'用户换一个 Runtime 或新开对话后，仍能找到同一个项目的目标、进度和未完成工作','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('MIXED-OWNER',1,'真实结果继续有效','mixed-runtime','2026-09-10T07:29:38.102Z','');
INSERT INTO goal_event_agreements VALUES('OLD-HUMAN',1,'用户亲自核对付款体验','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('OLD-POLICY',1,'实际付款成功','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('OLD-RISK',1,'结果可以打开','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('ONBOARDING',1,'用户首次进入后能选择项目、找到可做 Goal，并理解 Runtime 为什么绑定到它','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('PLATFORM',1,'不同 AI、会话和工具读取同一份 Goal、关系、决定、进度与完成依据','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('RELEASE',1,'用户完成安装后知道如何启动页面、连接正在使用的 Runtime，以及为什么需要新开会话','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('V1',1,'用户能把一个模糊想法变成清楚的目标树，并知道下一步、阻塞和完成依据','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('WEB',1,'用户不用理解内部协议，也能看出项目要解决什么、当前进展、谁该做什么和为什么被阻塞','migration:36','2026-10-04T20:13:22.280Z','');
INSERT INTO goal_event_agreements VALUES('WORKSPACE',1,'用户在一个窗口里查看 Goal Tree、Focus、Graph 和 Goal-bound Runtime','migration:36','2026-10-04T20:13:22.280Z','');
CREATE TABLE goal_event_progress_summaries (
    summary_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    summary_text TEXT NOT NULL,
    based_on_cursor INTEGER NOT NULL,
    next_step TEXT,
    next_actor TEXT,
    actor_id TEXT NOT NULL,
    recorded_at TEXT NOT NULL
  );
CREATE TABLE goal_event_concerns (
    concern_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    title TEXT NOT NULL,
    statement TEXT NOT NULL,
    scope_json TEXT NOT NULL,
    blocks_closure INTEGER NOT NULL CHECK (blocks_closure IN (0, 1)),
    status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'accepted', 'overturned')),
    resolution_reason TEXT,
    resolution_event_id TEXT,
    cited_decision_id TEXT,
    previous_status TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    cited_subjects_json TEXT NOT NULL DEFAULT '[]'
  );
INSERT INTO goal_event_concerns VALUES('imported-risk:MIXED-OWNER:approved-completion-risk','MIXED-OWNER','gevt-d3878186-7ae3-4167-91ee-f0b46db4bb05','交付输入尚有缺口','交付输入尚有缺口；输入全部补齐','{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"}',1,'open',NULL,NULL,NULL,NULL,'2026-10-04T20:13:22.280Z','2026-10-04T20:13:22.280Z','[]');
INSERT INTO goal_event_concerns VALUES('imported-risk:MIXED-OWNER:mixed-shared-risk','MIXED-OWNER','gevt-51870236-d7fa-40d3-aaa8-76029c2480f4','共享输入记录仍有遗漏','共享输入记录仍有遗漏；缺失记录全部补齐','{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"}',1,'open',NULL,NULL,NULL,NULL,'2026-10-04T20:13:22.280Z','2026-10-04T20:13:22.280Z','[]');
INSERT INTO goal_event_concerns VALUES('imported-risk:OLD-HUMAN:mixed-shared-risk','OLD-HUMAN','gevt-fbcdd74a-6cf4-438b-8915-2eddc4a4cf0f','共享输入记录仍有遗漏','共享输入记录仍有遗漏；缺失记录全部补齐','{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"}',1,'open',NULL,NULL,NULL,NULL,'2026-10-04T20:13:22.280Z','2026-10-04T20:13:22.280Z','[]');
INSERT INTO goal_event_concerns VALUES('imported-risk:OLD-RISK:legacy-completion-risk','OLD-RISK','gevt-664088c7-88c8-4358-b8ce-6f49f5aa48ac','付款记录存在遗漏，结果未确认','付款记录存在遗漏，结果未确认；全部付款记录可读取','{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"}',1,'open',NULL,NULL,NULL,NULL,'2026-10-04T20:13:22.280Z','2026-10-04T20:13:22.280Z','[]');
CREATE TABLE goal_event_decision_requests (
    request_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    question TEXT NOT NULL,
    options_json TEXT NOT NULL,
    scope_json TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT 'suggestion' CHECK (purpose IN ('suggestion', 'action', 'agreement_change')),
    proposed_change_json TEXT,
    commitment_json TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'decided')),
    created_at TEXT NOT NULL
  );
CREATE TABLE goal_event_applied_decisions (
    decision_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    governance_decision_id TEXT NOT NULL,
    request_id TEXT,
    event_id TEXT NOT NULL,
    selected_option_id TEXT,
    conclusion TEXT NOT NULL,
    accepts_requirements INTEGER NOT NULL CHECK (accepts_requirements IN (0, 1)),
    effects_json TEXT NOT NULL DEFAULT '[]',
    scope_json TEXT NOT NULL,
    commitment_json TEXT NOT NULL DEFAULT '{"outcome":"","requirements":[]}',
    authorized_change_json TEXT,
    config_version INTEGER,
    agreement_version INTEGER,
    actor_id TEXT NOT NULL,
    authority_source TEXT NOT NULL CHECK (authority_source IN ('web', 'management')),
    recorded_at TEXT NOT NULL
  );
INSERT INTO goal_event_applied_decisions VALUES('gdec-10ae30b3-8436-48de-97a4-2b547845901b','MIXED-OWNER','gedec-97ffa149-4a53-4ae0-b46d-be5d90c43685',NULL,'gevt-f4b4a960-29b4-4e3b-861c-53a8c6501a7b',NULL,'我已经核对本 Goal 的当前交付，同意满足人工验收责任；剩余输入遗漏修复后可以完成',0,'[{"kind":"authorize_action","action":"complete"}]','{"requirement_ids":[],"event_ids":[],"concern_ids":[],"action":"complete"}','{"outcome":"真实结果继续有效","requirements":[{"requirement_id":"MIXED-C1","statement":"结果确实可读","human_decision_required":false,"bound_type_ids":[]},{"requirement_id":"imported-policy:MIXED-OWNER","statement":"本项目完成必须由用户验收","human_decision_required":true,"bound_type_ids":[]}]}',NULL,1,1,'existing-user','web','2026-09-10T08:10:41.750Z');
CREATE TABLE goal_event_closures (
    closure_id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('complete', 'cancel')),
    result TEXT,
    reason TEXT NOT NULL,
    completion_applied INTEGER NOT NULL CHECK (completion_applied IN (0, 1)),
    expected_config_version INTEGER NOT NULL,
    expected_agreement_version INTEGER NOT NULL DEFAULT 0,
    config_version INTEGER,
    agreement_version INTEGER,
    unmet_reasons_json TEXT NOT NULL DEFAULT '[]',
    superseded INTEGER NOT NULL CHECK (superseded IN (0, 1)),
    superseded_reason TEXT,
    recorded_at TEXT NOT NULL,
    acceptance_round INTEGER
  );
INSERT INTO goal_event_closures VALUES('gclo-3e70fd53-50ac-45e8-b8ca-9d5060ed4954','MIXED-OWNER','gevt-5927be9a-4053-479e-b471-66b9cd948102','complete','实际结果可读','保留真实人工批准，核对剩余风险',0,1,1,1,1,'[{"code":"event_closure.blocking_risk","message":"未解决的完成风险：交付输入尚有缺口"}]',0,NULL,'2026-09-10T08:10:41.753Z',NULL);
CREATE TABLE goal_event_work_status (
    goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
    work_status TEXT NOT NULL CHECK (work_status IN ('open', 'completed', 'cancelled')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (goal_id)
  );
INSERT INTO goal_event_work_status VALUES('ADOPTION','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('AUTO-CONNECT','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('CORE','completed','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('DESKTOP','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('DOCS','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('GRAPH','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('INTERFACES','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('MIXED-OWNER','open','2026-09-10T07:29:38.102Z');
INSERT INTO goal_event_work_status VALUES('OLD-HUMAN','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('OLD-POLICY','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('OLD-RISK','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('ONBOARDING','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('PLATFORM','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('RELEASE','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('V1','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('WEB','open','2026-10-04T20:13:22.280Z');
INSERT INTO goal_event_work_status VALUES('WORKSPACE','open','2026-10-04T20:13:22.280Z');
CREATE TABLE goal_tree_proposals (
    proposal_id TEXT PRIMARY KEY,
    root_goal_id TEXT REFERENCES goals(goal_id) ON DELETE SET NULL,
    submitted_by TEXT NOT NULL,
    submitted_session_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('pending', 'superseded', 'approved', 'partially_applied', 'rejected', 'dismissed', 'closed')),
    version INTEGER NOT NULL,
    supersedes_proposal_id TEXT REFERENCES goal_tree_proposals(proposal_id),
    base_event_cursor INTEGER NOT NULL,
    summary TEXT NOT NULL,
    narrative_json TEXT,
    decision_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    decided_at TEXT
  );
CREATE TABLE goal_tree_proposal_items (
    item_id TEXT PRIMARY KEY,
    proposal_id TEXT NOT NULL REFERENCES goal_tree_proposals(proposal_id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('goal', 'relation')),
    operation TEXT NOT NULL CHECK (operation IN ('create', 'deactivate')),
    payload_json TEXT NOT NULL,
    source_refs_json TEXT NOT NULL,
    reason TEXT NOT NULL,
    explanation_json TEXT,
    confidence REAL NOT NULL,
    affected_objects_json TEXT NOT NULL,
    baseline_versions_json TEXT NOT NULL,
    requires_user_confirmation INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL CHECK (state IN ('pending', 'conflict', 'superseded', 'approved', 'applied', 'rejected', 'dismissed')),
    conflict_json TEXT,
    materialized_objects_json TEXT NOT NULL DEFAULT '[]',
    revision_proposal_id TEXT REFERENCES goal_tree_proposals(proposal_id),
    supersedes_item_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(proposal_id, ordinal)
  );
CREATE TABLE goal_tree_item_effects (
    effect_id TEXT PRIMARY KEY,
    proposal_id TEXT NOT NULL REFERENCES goal_tree_proposals(proposal_id) ON DELETE CASCADE,
    item_id TEXT NOT NULL REFERENCES goal_tree_proposal_items(item_id) ON DELETE CASCADE,
    approval_id TEXT NOT NULL,
    result TEXT NOT NULL CHECK (result IN ('confirmed', 'rejected', 'revised', 'conflict')),
    runtime_actor_id TEXT,
    reason TEXT NOT NULL,
    revision_proposal_id TEXT REFERENCES goal_tree_proposals(proposal_id),
    materialized_objects_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );
CREATE TABLE inbox_scene_bindings (
      scene_id TEXT PRIMARY KEY,
      action_binding_json TEXT NOT NULL,
      binding_revision TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
CREATE TABLE schedule_plugin_reminders (
    id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, installation_id TEXT,
    record_json TEXT NOT NULL
  );
CREATE TABLE schedule_operations (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE, record_json TEXT NOT NULL
  );
CREATE TABLE schedule_operation_occurrences (
    operation_id TEXT NOT NULL, due_at TEXT NOT NULL, record_json TEXT NOT NULL,
    PRIMARY KEY (operation_id, due_at)
  );
CREATE TABLE schedule_missed_runs (
    run_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('task', 'operation', 'reminder')),
    ref TEXT NOT NULL, title TEXT NOT NULL, due_at TEXT NOT NULL, missed_at TEXT NOT NULL,
    decision TEXT CHECK (decision IN ('run_now', 'skip')), decided_at TEXT
  );
CREATE TABLE feed_out_rules (
      rule_id TEXT NOT NULL,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      match_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      admission TEXT NOT NULL,
      judgment_json TEXT,
      revision TEXT NOT NULL,
      PRIMARY KEY (rule_id)
    );
CREATE TABLE feed_items (
      item_id TEXT NOT NULL,
      source_id TEXT,
      signal_id TEXT,
      signal_revision INTEGER,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      body TEXT,
      source_kind TEXT NOT NULL,
      source_label TEXT NOT NULL,
      external_id TEXT,
      url TEXT,
      origin_status TEXT NOT NULL,
      priority TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      author TEXT,
      disposition TEXT NOT NULL CHECK (disposition IN ('inbox', 'saved', 'promoted', 'archived')),
      read_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      source_created_at TEXT NOT NULL,
      source_updated_at TEXT NOT NULL,
      imported_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (item_id)
    );
CREATE TABLE feed_materials (
      material_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      canonical_url TEXT,
      title TEXT NOT NULL,
      source_name TEXT NOT NULL,
      published_at TEXT,
      preview TEXT NOT NULL DEFAULT '',
      content_hash TEXT,
      content_ref TEXT,
      content_available INTEGER NOT NULL DEFAULT 0,
      content_type TEXT,
      character_count INTEGER,
      captured_at TEXT,
      provenance_json TEXT NOT NULL DEFAULT '{}',
      imported_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (material_id),
      FOREIGN KEY (item_id) REFERENCES feed_items(item_id) ON DELETE CASCADE
    );
CREATE TABLE feed_item_events (
      event_id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      at TEXT NOT NULL
    );
CREATE TABLE feed_sources (
      source_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      definition_id TEXT,
      sync_kind TEXT NOT NULL DEFAULT 'manual' CHECK (sync_kind IN ('public_source', 'github', 'gmail', 'connector', 'manual')),
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      item_count INTEGER NOT NULL DEFAULT 0,
      origin TEXT NOT NULL CHECK (origin = 'molis_work'),
      config_json TEXT NOT NULL DEFAULT '{}',
      schedule_json TEXT NOT NULL DEFAULT '{"mode":"manual"}',
      credential_ref TEXT,
      account_label TEXT,
      last_sync_at TEXT,
      last_outcome TEXT,
      last_error_code TEXT,
      imported_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id)
);
CREATE TABLE source_events (
      event_id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('source.created', 'source.updated', 'source.status_changed', 'source.retired')),
      payload_json TEXT NOT NULL,
      at TEXT NOT NULL
    );
CREATE TABLE signals (
      signal_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      provider_dedupe_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      content_refs_json TEXT NOT NULL DEFAULT '[]',
      raw_event_id TEXT NOT NULL,
      adapter_plugin_id TEXT NOT NULL,
      adapter_version TEXT NOT NULL,
      provenance_json TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      validation TEXT NOT NULL CHECK (validation = 'accepted'),
      superseded_by TEXT,
      withdrawn_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (signal_id),
      UNIQUE (source_id, provider_dedupe_id)
    );
CREATE TABLE signal_revisions (
      signal_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      draft_json TEXT NOT NULL,
      accepted_at TEXT NOT NULL,
      PRIMARY KEY (signal_id, revision)
    );
CREATE TABLE signal_events (
      event_id TEXT PRIMARY KEY,
      signal_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('signal.accepted', 'signal.changed')),
      revision INTEGER NOT NULL,
      at TEXT NOT NULL
    );
CREATE TABLE listener_instances (
      source_id TEXT NOT NULL,
      cursor_json TEXT NOT NULL DEFAULT '{}',
      state TEXT NOT NULL CHECK (state IN ('idle', 'listening', 'retry_wait', 'quarantined')),
      attempt INTEGER NOT NULL DEFAULT 0,
      retry_at TEXT,
      last_error_code TEXT,
      lease_owner TEXT,
      lease_expires_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id)
    );
CREATE TABLE listener_deliveries (
      source_id TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      raw_event_id TEXT NOT NULL,
      provider_dedupe_id TEXT NOT NULL,
      raw_event_json TEXT NOT NULL,
      cursor_after_json TEXT,
      adapter_plugin_id TEXT NOT NULL,
      adapter_version TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'retry_wait', 'accepted', 'quarantined')),
      attempt INTEGER NOT NULL DEFAULT 0,
      signal_id TEXT,
      last_error_code TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id, raw_event_id)
    );
CREATE TABLE feed_source_runs (
      run_id TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      phase TEXT NOT NULL CHECK (phase IN ('running', 'terminal', 'interrupted')),
      outcome TEXT,
      empty INTEGER NOT NULL DEFAULT 0,
      error_code TEXT,
      receipt_json TEXT,
      created_count INTEGER NOT NULL DEFAULT 0,
      deduped_count INTEGER NOT NULL DEFAULT 0,
      recovery_count INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (run_id),
      UNIQUE (operation_id)
    );
CREATE TABLE feed_missed_pulls (
      run_id TEXT NOT NULL, source_id TEXT NOT NULL, title TEXT NOT NULL, due_at TEXT NOT NULL, missed_at TEXT NOT NULL,
      decision TEXT CHECK (decision IN ('run_now', 'skip')), decided_at TEXT,
      PRIMARY KEY (run_id)
    );
CREATE TABLE coding_sessions (
      session_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      state TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      goal_id TEXT,
      runtime_id TEXT NOT NULL,
      runtime_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      -- Who holds the unfinished plan steps, as last read: lets a list across projects show what waits on the person.
      steps_json TEXT,
      -- Background commands the session left running, as last read: lets the list across projects show and stop them.
      background_json TEXT
    );
CREATE TABLE coding_plan_drafts (
      session_id TEXT PRIMARY KEY REFERENCES coding_sessions(session_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      draft_json TEXT NOT NULL
    );
CREATE TABLE coding_plan_versions (
      session_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL CHECK (revision > 0)
    );
CREATE TABLE coding_inputs (
  session_id TEXT PRIMARY KEY REFERENCES coding_sessions(session_id) ON DELETE CASCADE, revision INTEGER NOT NULL CHECK(revision>0),
  draft TEXT NOT NULL, questions_json TEXT NOT NULL
 );
CREATE TABLE coding_input_versions (
  session_id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>0)
 );
CREATE TABLE coding_saved_history (
 session_id TEXT NOT NULL REFERENCES coding_sessions(session_id) ON DELETE CASCADE,source_id TEXT NOT NULL,archive_json TEXT NOT NULL,
 PRIMARY KEY(session_id,source_id));
CREATE TABLE risk_items (
      risk_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      statement TEXT NOT NULL,
      impact TEXT NOT NULL CHECK (impact IN ('high', 'medium', 'low')),
      likelihood TEXT NOT NULL CHECK (likelihood IN ('high', 'medium', 'low')),
      treatment TEXT NOT NULL,
      owner_name TEXT,
      status TEXT NOT NULL CHECK (status IN ('open', 'mitigating', 'accepted', 'closed')),
      revision INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      closed_at TEXT
    );
INSERT INTO sqlite_sequence VALUES('events',57);
INSERT INTO sqlite_sequence VALUES('events',57);
INSERT INTO sqlite_sequence VALUES('sync_10e5df2f041716900b0b9f1d7dab_replica_changes',0);
INSERT INTO sqlite_sequence VALUES('events',57);
INSERT INTO sqlite_sequence VALUES('project_approvals_replica_changes',0);
INSERT INTO sqlite_sequence VALUES('acceptance_replica_changes',0);
INSERT INTO sqlite_sequence VALUES('attention_replica_changes',0);
CREATE TRIGGER artifacts_sync_identity_insert AFTER INSERT ON library_artifacts BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array(NEW.project_id,'artifact',NEW.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER artifacts_sync_identity_update AFTER UPDATE ON library_artifacts BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array(NEW.project_id,'artifact',NEW.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER artifacts_sync_identity_delete AFTER DELETE ON library_artifacts BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array(OLD.project_id,'artifact',OLD.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER artifacts_sync_version_insert AFTER INSERT ON library_artifact_versions WHEN (SELECT project_id FROM library_artifacts WHERE artifact_id=NEW.artifact_id) IS NOT NULL BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array((SELECT project_id FROM library_artifacts WHERE artifact_id=NEW.artifact_id),'artifact',NEW.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER artifacts_sync_version_update AFTER UPDATE ON library_artifact_versions WHEN (SELECT project_id FROM library_artifacts WHERE artifact_id=NEW.artifact_id) IS NOT NULL BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array((SELECT project_id FROM library_artifacts WHERE artifact_id=NEW.artifact_id),'artifact',NEW.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER artifacts_sync_version_delete AFTER DELETE ON library_artifact_versions WHEN (SELECT project_id FROM library_artifacts WHERE artifact_id=OLD.artifact_id) IS NOT NULL BEGIN INSERT INTO artifacts_replica_changes(key) SELECT json_array((SELECT project_id FROM library_artifacts WHERE artifact_id=OLD.artifact_id),'artifact',OLD.artifact_id) WHERE (SELECT applying FROM artifacts_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER process_items_sync_identity_insert AFTER INSERT ON process_items BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array(NEW.project_id,'process_item',NEW.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER process_items_sync_identity_update AFTER UPDATE ON process_items BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array(NEW.project_id,'process_item',NEW.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER process_items_sync_identity_delete AFTER DELETE ON process_items BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array(OLD.project_id,'process_item',OLD.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER process_items_sync_version_insert AFTER INSERT ON process_item_versions WHEN (SELECT project_id FROM process_items WHERE artifact_id=NEW.artifact_id) IS NOT NULL BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array((SELECT project_id FROM process_items WHERE artifact_id=NEW.artifact_id),'process_item',NEW.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER process_items_sync_version_update AFTER UPDATE ON process_item_versions WHEN (SELECT project_id FROM process_items WHERE artifact_id=NEW.artifact_id) IS NOT NULL BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array((SELECT project_id FROM process_items WHERE artifact_id=NEW.artifact_id),'process_item',NEW.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER process_items_sync_version_delete AFTER DELETE ON process_item_versions WHEN (SELECT project_id FROM process_items WHERE artifact_id=OLD.artifact_id) IS NOT NULL BEGIN INSERT INTO process_items_replica_changes(key) SELECT json_array((SELECT project_id FROM process_items WHERE artifact_id=OLD.artifact_id),'process_item',OLD.artifact_id) WHERE (SELECT applying FROM process_items_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER builder_content_private_sync_insert AFTER INSERT ON plugin_private_values WHEN NEW.item_key='plugin-builder:agent-built:v1' AND substr(NEW.install_id,1,13)='agent-studio:' BEGIN INSERT INTO builder_replica_changes(key) SELECT key FROM (SELECT json_array(substr(NEW.install_id,14),'builder_content',entries.item_id) AS key FROM (SELECT json_extract(value,'$.id') AS item_id FROM json_each(NEW.item_value,'$.builds') UNION SELECT json_extract(value,'$.buildId') AS item_id FROM json_each(NEW.item_value,'$.releases')) AS entries) WHERE (SELECT applying FROM builder_replica_state WHERE id=1)=0; END;
CREATE TRIGGER builder_content_private_sync_delete AFTER DELETE ON plugin_private_values WHEN OLD.item_key='plugin-builder:agent-built:v1' AND substr(OLD.install_id,1,13)='agent-studio:' BEGIN INSERT INTO builder_replica_changes(key) SELECT key FROM (SELECT json_array(substr(OLD.install_id,14),'builder_content',entries.item_id) AS key FROM (SELECT json_extract(value,'$.id') AS item_id FROM json_each(OLD.item_value,'$.builds') UNION SELECT json_extract(value,'$.buildId') AS item_id FROM json_each(OLD.item_value,'$.releases')) AS entries) WHERE (SELECT applying FROM builder_replica_state WHERE id=1)=0; END;
CREATE TRIGGER builder_content_private_sync_update AFTER UPDATE OF item_value ON plugin_private_values WHEN NEW.item_key='plugin-builder:agent-built:v1' AND substr(NEW.install_id,1,13)='agent-studio:' AND NEW.install_id=OLD.install_id AND NEW.item_key=OLD.item_key BEGIN INSERT INTO builder_replica_changes(key) SELECT key FROM (SELECT json_array(substr(NEW.install_id,14),'builder_content',entries.item_id) AS key FROM (SELECT json_extract(value,'$.id') AS item_id FROM json_each(OLD.item_value,'$.builds') UNION SELECT json_extract(value,'$.buildId') AS item_id FROM json_each(OLD.item_value,'$.releases') UNION SELECT json_extract(value,'$.id') AS item_id FROM json_each(NEW.item_value,'$.builds') UNION SELECT json_extract(value,'$.buildId') AS item_id FROM json_each(NEW.item_value,'$.releases')) AS entries WHERE ((SELECT json_group_array(json(value)) FROM json_each(OLD.item_value,'$.builds') WHERE json_extract(value,'$.id')=entries.item_id) || (SELECT json_group_array(json(value)) FROM json_each(OLD.item_value,'$.releases') WHERE json_extract(value,'$.buildId')=entries.item_id)) IS NOT ((SELECT json_group_array(json(value)) FROM json_each(NEW.item_value,'$.builds') WHERE json_extract(value,'$.id')=entries.item_id) || (SELECT json_group_array(json(value)) FROM json_each(NEW.item_value,'$.releases') WHERE json_extract(value,'$.buildId')=entries.item_id))) WHERE (SELECT applying FROM builder_replica_state WHERE id=1)=0; END;
CREATE TRIGGER builder_content_private_sync_move_old AFTER UPDATE OF install_id,item_key ON plugin_private_values WHEN OLD.item_key='plugin-builder:agent-built:v1' AND substr(OLD.install_id,1,13)='agent-studio:' AND NOT (NEW.install_id=OLD.install_id AND NEW.item_key=OLD.item_key) BEGIN INSERT INTO builder_replica_changes(key) SELECT key FROM (SELECT json_array(substr(OLD.install_id,14),'builder_content',entries.item_id) AS key FROM (SELECT json_extract(value,'$.id') AS item_id FROM json_each(OLD.item_value,'$.builds') UNION SELECT json_extract(value,'$.buildId') AS item_id FROM json_each(OLD.item_value,'$.releases')) AS entries) WHERE (SELECT applying FROM builder_replica_state WHERE id=1)=0; END;
CREATE TRIGGER builder_content_private_sync_move_new AFTER UPDATE OF install_id,item_key ON plugin_private_values WHEN NEW.item_key='plugin-builder:agent-built:v1' AND substr(NEW.install_id,1,13)='agent-studio:' AND NOT (NEW.install_id=OLD.install_id AND NEW.item_key=OLD.item_key) BEGIN INSERT INTO builder_replica_changes(key) SELECT key FROM (SELECT json_array(substr(NEW.install_id,14),'builder_content',entries.item_id) AS key FROM (SELECT json_extract(value,'$.id') AS item_id FROM json_each(NEW.item_value,'$.builds') UNION SELECT json_extract(value,'$.buildId') AS item_id FROM json_each(NEW.item_value,'$.releases')) AS entries) WHERE (SELECT applying FROM builder_replica_state WHERE id=1)=0; END;
CREATE TRIGGER project_approvals_decisions_insert AFTER INSERT ON project_review_decisions BEGIN INSERT INTO project_approvals_replica_changes(key) SELECT json_array(NEW.project_id,'project_approvals',NEW.project_id) WHERE (SELECT applying FROM project_approvals_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER project_approvals_rules_insert AFTER INSERT ON project_approval_rules BEGIN INSERT INTO project_approvals_replica_changes(key) SELECT json_array(NEW.project_id,'project_approvals',NEW.project_id) WHERE (SELECT applying FROM project_approvals_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER project_approvals_rules_update AFTER UPDATE ON project_approval_rules BEGIN INSERT INTO project_approvals_replica_changes(key) SELECT json_array(NEW.project_id,'project_approvals',NEW.project_id) WHERE (SELECT applying FROM project_approvals_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER project_guidance_entries_insert AFTER INSERT ON guidance_entries BEGIN INSERT INTO project_guidance_replica_changes(key) SELECT json_array(NEW.project_id,'project_guidance',NEW.project_id) WHERE (SELECT applying FROM project_guidance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER project_guidance_entries_update AFTER UPDATE ON guidance_entries BEGIN INSERT INTO project_guidance_replica_changes(key) SELECT json_array(NEW.project_id,'project_guidance',NEW.project_id) WHERE (SELECT applying FROM project_guidance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER project_guidance_revisions_insert AFTER INSERT ON guidance_revisions BEGIN INSERT INTO project_guidance_replica_changes(key) SELECT json_array(NEW.project_id,'project_guidance',NEW.project_id) WHERE (SELECT applying FROM project_guidance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER acceptance_requirements_no_update BEFORE UPDATE ON acceptance_requirements
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_requirements_no_delete BEFORE DELETE ON acceptance_requirements
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_deliveries_no_update BEFORE UPDATE ON acceptance_deliveries
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_deliveries_no_delete BEFORE DELETE ON acceptance_deliveries
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_checks_no_update BEFORE UPDATE ON acceptance_checks
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_checks_no_delete BEFORE DELETE ON acceptance_checks
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_decisions_no_update BEFORE UPDATE ON acceptance_decisions
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_decisions_no_delete BEFORE DELETE ON acceptance_decisions
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_requirements_mark AFTER INSERT ON acceptance_requirements BEGIN INSERT INTO acceptance_replica_changes(key) SELECT (SELECT json_array(s.project_id,'acceptance',s.provider_id,s.subject_kind,s.subject_id) FROM acceptance_subjects s WHERE s.subject_no=NEW.subject_no) WHERE (SELECT applying FROM acceptance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER acceptance_deliveries_mark AFTER INSERT ON acceptance_deliveries BEGIN INSERT INTO acceptance_replica_changes(key) SELECT (SELECT json_array(s.project_id,'acceptance',s.provider_id,s.subject_kind,s.subject_id) FROM acceptance_subjects s WHERE s.subject_no=NEW.subject_no) WHERE (SELECT applying FROM acceptance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER acceptance_checks_mark AFTER INSERT ON acceptance_checks BEGIN INSERT INTO acceptance_replica_changes(key) SELECT (SELECT json_array(s.project_id,'acceptance',s.provider_id,s.subject_kind,s.subject_id) FROM acceptance_subjects s WHERE s.subject_no=NEW.subject_no) WHERE (SELECT applying FROM acceptance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER acceptance_decisions_mark AFTER INSERT ON acceptance_decisions BEGIN INSERT INTO acceptance_replica_changes(key) SELECT (SELECT json_array(s.project_id,'acceptance',s.provider_id,s.subject_kind,s.subject_id) FROM acceptance_subjects s WHERE s.subject_no=NEW.subject_no) WHERE (SELECT applying FROM acceptance_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER sync_10e5df2f041716900b0b9f1d7dab_context_insert AFTER INSERT ON context_edges WHEN NEW.scope_kind='personal' AND ((json_extract(NEW.source_json,'$.module')='plugins' AND json_extract(NEW.source_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891') OR (json_extract(NEW.target_json,'$.module')='plugins' AND json_extract(NEW.target_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891')) BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT json_array(NEW.scope_id,'project_goals',NEW.scope_id) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER sync_10e5df2f041716900b0b9f1d7dab_context_update AFTER UPDATE ON context_edges WHEN NEW.scope_kind='personal' AND ((json_extract(NEW.source_json,'$.module')='plugins' AND json_extract(NEW.source_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891') OR (json_extract(NEW.target_json,'$.module')='plugins' AND json_extract(NEW.target_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891')) BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT json_array(NEW.scope_id,'project_goals',NEW.scope_id) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER sync_10e5df2f041716900b0b9f1d7dab_context_delete BEFORE DELETE ON context_edges WHEN OLD.scope_kind='personal' AND ((json_extract(OLD.source_json,'$.module')='plugins' AND json_extract(OLD.source_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891') OR (json_extract(OLD.target_json,'$.module')='plugins' AND json_extract(OLD.target_json,'$.plugin_id')='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891')) BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT json_array(OLD.scope_id,'project_goals',OLD.scope_id) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER sync_10e5df2f041716900b0b9f1d7dab_journal AFTER INSERT ON events WHEN substr(NEW.type,1,37)='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:' AND NEW.type NOT IN ('1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:board.created') BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT json_array(NEW.project_id,'project_goals',NEW.project_id) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER "sync_25a8ae761df2139b5bf49065902f_track_0_insert" AFTER INSERT ON "schedule_conversation_tasks" BEGIN INSERT INTO sync_25a8ae761df2139b5bf49065902f_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_25a8ae761df2139b5bf49065902f_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_25a8ae761df2139b5bf49065902f_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_25a8ae761df2139b5bf49065902f_track_0_update" AFTER UPDATE ON "schedule_conversation_tasks" BEGIN INSERT INTO sync_25a8ae761df2139b5bf49065902f_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_25a8ae761df2139b5bf49065902f_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_25a8ae761df2139b5bf49065902f_replica_state WHERE id=1)=0;INSERT INTO sync_25a8ae761df2139b5bf49065902f_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_25a8ae761df2139b5bf49065902f_context" WHERE id=1),'schedule_task',OLD."task_id") AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_25a8ae761df2139b5bf49065902f_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_25a8ae761df2139b5bf49065902f_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_25a8ae761df2139b5bf49065902f_track_0_delete" AFTER DELETE ON "schedule_conversation_tasks" BEGIN INSERT INTO sync_25a8ae761df2139b5bf49065902f_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_25a8ae761df2139b5bf49065902f_context" WHERE id=1),'schedule_task',OLD."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_25a8ae761df2139b5bf49065902f_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_25a8ae761df2139b5bf49065902f_track_1_insert" AFTER INSERT ON "schedule_conversation_turns" BEGIN INSERT INTO sync_25a8ae761df2139b5bf49065902f_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_25a8ae761df2139b5bf49065902f_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_25a8ae761df2139b5bf49065902f_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_25a8ae761df2139b5bf49065902f_track_1_update" AFTER UPDATE ON "schedule_conversation_turns" BEGIN INSERT INTO sync_25a8ae761df2139b5bf49065902f_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_25a8ae761df2139b5bf49065902f_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_25a8ae761df2139b5bf49065902f_replica_state WHERE id=1)=0;INSERT INTO sync_25a8ae761df2139b5bf49065902f_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_25a8ae761df2139b5bf49065902f_context" WHERE id=1),'schedule_task',OLD."task_id") AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_25a8ae761df2139b5bf49065902f_context" WHERE id=1),'schedule_task',NEW."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_25a8ae761df2139b5bf49065902f_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_25a8ae761df2139b5bf49065902f_track_1_delete" AFTER DELETE ON "schedule_conversation_turns" BEGIN INSERT INTO sync_25a8ae761df2139b5bf49065902f_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_25a8ae761df2139b5bf49065902f_context" WHERE id=1),'schedule_task',OLD."task_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_25a8ae761df2139b5bf49065902f_replica_state WHERE id=1)=0; END;
CREATE TRIGGER surface_corrections_insert AFTER INSERT ON surface_corrections BEGIN INSERT INTO surface_corrections_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'surface_corrections',(SELECT project_id FROM project_root)) WHERE (SELECT applying FROM surface_corrections_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER surface_corrections_update AFTER UPDATE ON surface_corrections BEGIN INSERT INTO surface_corrections_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'surface_corrections',(SELECT project_id FROM project_root)) WHERE (SELECT applying FROM surface_corrections_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER surface_corrections_delete AFTER DELETE ON surface_corrections BEGIN INSERT INTO surface_corrections_replica_changes(key) SELECT json_array((SELECT project_id FROM project_root),'surface_corrections',(SELECT project_id FROM project_root)) WHERE (SELECT applying FROM surface_corrections_replica_state WHERE id=1)=0 AND ((SELECT count(*) FROM project_root)=1); END;
CREATE TRIGGER attention_attention_entries_insert AFTER INSERT ON attention_entries BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(NEW.project_id,'project_attention',NEW.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER attention_attention_entries_update AFTER UPDATE ON attention_entries BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(NEW.project_id,'project_attention',NEW.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER attention_attention_entries_delete AFTER DELETE ON attention_entries BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(OLD.project_id,'project_attention',OLD.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER attention_attention_events_insert AFTER INSERT ON attention_events BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(NEW.project_id,'project_attention',NEW.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER attention_attention_events_update AFTER UPDATE ON attention_events BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(NEW.project_id,'project_attention',NEW.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER attention_attention_events_delete AFTER DELETE ON attention_events BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(OLD.project_id,'project_attention',OLD.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER attention_attention_dispositions_insert AFTER INSERT ON attention_dispositions BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(NEW.project_id,'project_attention',NEW.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER attention_attention_dispositions_update AFTER UPDATE ON attention_dispositions BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(NEW.project_id,'project_attention',NEW.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER attention_attention_dispositions_delete AFTER DELETE ON attention_dispositions BEGIN INSERT INTO attention_replica_changes(key) SELECT json_array(OLD.project_id,'project_attention',OLD.project_id) WHERE (SELECT applying FROM attention_replica_state WHERE id=1)=0 AND (1=1); END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_0_insert" AFTER INSERT ON "boards" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE (1=1) AND (EXISTS (SELECT 1 FROM "goals" AS sync_exists))) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_0_update" AFTER UPDATE ON "boards" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE (1=1) AND (EXISTS (SELECT 1 FROM "goals" AS sync_exists))) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE (1=1) AND (EXISTS (SELECT 1 FROM "goals" AS sync_exists)) EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE (1=1) AND (EXISTS (SELECT 1 FROM "goals" AS sync_exists))) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_0_delete" AFTER DELETE ON "boards" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE (1=1) AND (EXISTS (SELECT 1 FROM "goals" AS sync_exists))) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_1_insert" AFTER INSERT ON "goals" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_1_update" AFTER UPDATE ON "goals" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_1_delete" AFTER DELETE ON "goals" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_3_insert" AFTER INSERT ON "goal_relations" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_3_update" AFTER UPDATE ON "goal_relations" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_3_delete" AFTER DELETE ON "goal_relations" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_4_insert" AFTER INSERT ON "goal_trash_records" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_4_update" AFTER UPDATE ON "goal_trash_records" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_4_delete" AFTER DELETE ON "goal_trash_records" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_20_insert" AFTER INSERT ON "input_bindings" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_20_update" AFTER UPDATE ON "input_bindings" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_20_delete" AFTER DELETE ON "input_bindings" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_6_insert" AFTER INSERT ON "goal_event_configs" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_6_update" AFTER UPDATE ON "goal_event_configs" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_6_delete" AFTER DELETE ON "goal_event_configs" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_7_insert" AFTER INSERT ON "goal_event_config_versions" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_7_update" AFTER UPDATE ON "goal_event_config_versions" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_7_delete" AFTER DELETE ON "goal_event_config_versions" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_8_insert" AFTER INSERT ON "goal_event_types" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_8_update" AFTER UPDATE ON "goal_event_types" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_8_delete" AFTER DELETE ON "goal_event_types" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_9_insert" AFTER INSERT ON "goal_event_requirement_bindings" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_9_update" AFTER UPDATE ON "goal_event_requirement_bindings" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_9_delete" AFTER DELETE ON "goal_event_requirement_bindings" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_10_insert" AFTER INSERT ON "goal_work_events" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_10_update" AFTER UPDATE ON "goal_work_events" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_10_delete" AFTER DELETE ON "goal_work_events" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_11_insert" AFTER INSERT ON "goal_requirement_links" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_11_update" AFTER UPDATE ON "goal_requirement_links" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_11_delete" AFTER DELETE ON "goal_requirement_links" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_12_insert" AFTER INSERT ON "goal_event_state_owners" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_12_update" AFTER UPDATE ON "goal_event_state_owners" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_12_delete" AFTER DELETE ON "goal_event_state_owners" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_13_insert" AFTER INSERT ON "goal_event_agreements" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_13_update" AFTER UPDATE ON "goal_event_agreements" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_13_delete" AFTER DELETE ON "goal_event_agreements" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_14_insert" AFTER INSERT ON "goal_event_progress_summaries" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_14_update" AFTER UPDATE ON "goal_event_progress_summaries" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_14_delete" AFTER DELETE ON "goal_event_progress_summaries" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_15_insert" AFTER INSERT ON "goal_event_concerns" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_15_update" AFTER UPDATE ON "goal_event_concerns" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_15_delete" AFTER DELETE ON "goal_event_concerns" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_16_insert" AFTER INSERT ON "goal_event_decision_requests" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_16_update" AFTER UPDATE ON "goal_event_decision_requests" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_16_delete" AFTER DELETE ON "goal_event_decision_requests" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_17_insert" AFTER INSERT ON "goal_event_applied_decisions" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_17_update" AFTER UPDATE ON "goal_event_applied_decisions" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_17_delete" AFTER DELETE ON "goal_event_applied_decisions" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_18_insert" AFTER INSERT ON "goal_event_closures" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_18_update" AFTER UPDATE ON "goal_event_closures" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_18_delete" AFTER DELETE ON "goal_event_closures" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_19_insert" AFTER INSERT ON "goal_event_work_status" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_19_update" AFTER UPDATE ON "goal_event_work_status" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_19_delete" AFTER DELETE ON "goal_event_work_status" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_21_insert" AFTER INSERT ON "goal_tree_proposals" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_21_update" AFTER UPDATE ON "goal_tree_proposals" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_21_delete" AFTER DELETE ON "goal_tree_proposals" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_22_insert" AFTER INSERT ON "goal_tree_proposal_items" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_22_update" AFTER UPDATE ON "goal_tree_proposal_items" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_22_delete" AFTER DELETE ON "goal_tree_proposal_items" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_23_insert" AFTER INSERT ON "goal_tree_item_effects" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_23_update" AFTER UPDATE ON "goal_tree_item_effects" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_23_delete" AFTER DELETE ON "goal_tree_item_effects" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_8443e8fac51a4437697f7ff8576e_track_0_insert" AFTER INSERT ON "feed_out_rules" BEGIN INSERT INTO sync_8443e8fac51a4437697f7ff8576e_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_8443e8fac51a4437697f7ff8576e_context" WHERE id=1),'feed_rule',NEW."rule_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_8443e8fac51a4437697f7ff8576e_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_8443e8fac51a4437697f7ff8576e_track_0_update" AFTER UPDATE ON "feed_out_rules" BEGIN INSERT INTO sync_8443e8fac51a4437697f7ff8576e_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_8443e8fac51a4437697f7ff8576e_context" WHERE id=1),'feed_rule',NEW."rule_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_8443e8fac51a4437697f7ff8576e_replica_state WHERE id=1)=0;INSERT INTO sync_8443e8fac51a4437697f7ff8576e_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_8443e8fac51a4437697f7ff8576e_context" WHERE id=1),'feed_rule',OLD."rule_id") AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_8443e8fac51a4437697f7ff8576e_context" WHERE id=1),'feed_rule',NEW."rule_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_8443e8fac51a4437697f7ff8576e_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_8443e8fac51a4437697f7ff8576e_track_0_delete" AFTER DELETE ON "feed_out_rules" BEGIN INSERT INTO sync_8443e8fac51a4437697f7ff8576e_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_8443e8fac51a4437697f7ff8576e_context" WHERE id=1),'feed_rule',OLD."rule_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_8443e8fac51a4437697f7ff8576e_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_3_insert" AFTER INSERT ON "feed_items" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_3_update" AFTER UPDATE ON "feed_items" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0;INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_3_delete" AFTER DELETE ON "feed_items" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_4_insert" AFTER INSERT ON "feed_materials" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_4_update" AFTER UPDATE ON "feed_materials" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0;INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_4_delete" AFTER DELETE ON "feed_materials" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_5_insert" AFTER INSERT ON "feed_item_events" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_5_update" AFTER UPDATE ON "feed_item_events" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0;INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_5_delete" AFTER DELETE ON "feed_item_events" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a497a71345c377679586e3a78983_track_0_insert" AFTER INSERT ON "feed_sources" BEGIN INSERT INTO sync_a497a71345c377679586e3a78983_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a497a71345c377679586e3a78983_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a497a71345c377679586e3a78983_track_0_update" AFTER UPDATE ON "feed_sources" BEGIN INSERT INTO sync_a497a71345c377679586e3a78983_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a497a71345c377679586e3a78983_replica_state WHERE id=1)=0;INSERT INTO sync_a497a71345c377679586e3a78983_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a497a71345c377679586e3a78983_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a497a71345c377679586e3a78983_track_0_delete" AFTER DELETE ON "feed_sources" BEGIN INSERT INTO sync_a497a71345c377679586e3a78983_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a497a71345c377679586e3a78983_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a497a71345c377679586e3a78983_track_1_insert" AFTER INSERT ON "source_events" BEGIN INSERT INTO sync_a497a71345c377679586e3a78983_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a497a71345c377679586e3a78983_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a497a71345c377679586e3a78983_track_1_update" AFTER UPDATE ON "source_events" BEGIN INSERT INTO sync_a497a71345c377679586e3a78983_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a497a71345c377679586e3a78983_replica_state WHERE id=1)=0;INSERT INTO sync_a497a71345c377679586e3a78983_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a497a71345c377679586e3a78983_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_a497a71345c377679586e3a78983_track_1_delete" AFTER DELETE ON "source_events" BEGIN INSERT INTO sync_a497a71345c377679586e3a78983_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1),'project_sources',(SELECT project_id FROM "sync_a497a71345c377679586e3a78983_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_a497a71345c377679586e3a78983_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_0_insert" AFTER INSERT ON "signals" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_0_update" AFTER UPDATE ON "signals" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0;INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_0_delete" AFTER DELETE ON "signals" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_1_insert" AFTER INSERT ON "signal_revisions" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_1_update" AFTER UPDATE ON "signal_revisions" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0;INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_1_delete" AFTER DELETE ON "signal_revisions" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_2_insert" AFTER INSERT ON "signal_events" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_2_update" AFTER UPDATE ON "signal_events" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0;INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_deb6de91d94caad3d5d8deb22632_track_2_delete" AFTER DELETE ON "signal_events" BEGIN INSERT INTO sync_deb6de91d94caad3d5d8deb22632_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1),'project_feed',(SELECT project_id FROM "sync_deb6de91d94caad3d5d8deb22632_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_deb6de91d94caad3d5d8deb22632_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_0_insert" AFTER INSERT ON "coding_sessions" BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_0_update" AFTER UPDATE ON "coding_sessions" WHEN ((OLD."title" IS NOT NEW."title" OR OLD."archived" IS NOT NEW."archived" OR OLD."goal_id" IS NOT NEW."goal_id")) OR ((OLD."state" IS NOT NEW."state") AND NEW."state" IN ('done','failed','stopped','cancelled') AND NEW."runtime_session_id" IS NOT NULL) BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0;INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_0_delete" AFTER DELETE ON "coding_sessions" BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_1_insert" AFTER INSERT ON "coding_plan_drafts" BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_1_update" AFTER UPDATE ON "coding_plan_drafts" BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0;INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_1_delete" AFTER DELETE ON "coding_plan_drafts" BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_3_insert" AFTER INSERT ON "coding_inputs" BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_3_update" AFTER UPDATE ON "coding_inputs" BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0;INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_3_delete" AFTER DELETE ON "coding_inputs" BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_2_insert" AFTER INSERT ON "coding_saved_history" BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_2_update" AFTER UPDATE ON "coding_saved_history" BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0;INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_fe960bdda7f1f02f1c6e05d1fbbf_track_2_delete" AFTER DELETE ON "coding_saved_history" BEGIN INSERT INTO sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1),'coding_content',(SELECT project_id FROM "sync_fe960bdda7f1f02f1c6e05d1fbbf_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_47ab0a2905b410a4f9874864f8e8_track_0_insert" AFTER INSERT ON "risk_items" BEGIN INSERT INTO sync_47ab0a2905b410a4f9874864f8e8_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_47ab0a2905b410a4f9874864f8e8_context" WHERE id=1),'risk',NEW."risk_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_47ab0a2905b410a4f9874864f8e8_replica_state WHERE id=1)=0;INSERT INTO "risk_editor_versions" ("risk_id","revision") SELECT NEW."risk_id",NEW."revision" WHERE 1=1 ON CONFLICT ("risk_id") DO UPDATE SET "revision"=MAX("revision",excluded."revision"); END;
CREATE TRIGGER "sync_47ab0a2905b410a4f9874864f8e8_track_0_update" AFTER UPDATE ON "risk_items" BEGIN INSERT INTO sync_47ab0a2905b410a4f9874864f8e8_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_47ab0a2905b410a4f9874864f8e8_context" WHERE id=1),'risk',NEW."risk_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_47ab0a2905b410a4f9874864f8e8_replica_state WHERE id=1)=0;INSERT INTO sync_47ab0a2905b410a4f9874864f8e8_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_47ab0a2905b410a4f9874864f8e8_context" WHERE id=1),'risk',OLD."risk_id") AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_47ab0a2905b410a4f9874864f8e8_context" WHERE id=1),'risk',NEW."risk_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_47ab0a2905b410a4f9874864f8e8_replica_state WHERE id=1)=0;INSERT INTO "risk_editor_versions" ("risk_id","revision") SELECT NEW."risk_id",NEW."revision" WHERE 1=1 ON CONFLICT ("risk_id") DO UPDATE SET "revision"=MAX("revision",excluded."revision"); END;
CREATE TRIGGER "sync_47ab0a2905b410a4f9874864f8e8_track_0_delete" AFTER DELETE ON "risk_items" BEGIN INSERT INTO sync_47ab0a2905b410a4f9874864f8e8_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_47ab0a2905b410a4f9874864f8e8_context" WHERE id=1),'risk',OLD."risk_id") AS key WHERE 1=1) WHERE (SELECT applying FROM sync_47ab0a2905b410a4f9874864f8e8_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_2_insert" AFTER INSERT ON "acceptance_criteria" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_2_update" AFTER UPDATE ON "acceptance_criteria" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_2_delete" AFTER DELETE ON "acceptance_criteria" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_5_insert" AFTER INSERT ON "goal_trash_relation_records" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_5_update" AFTER UPDATE ON "goal_trash_relation_records" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0;INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1 EXCEPT SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE TRIGGER "sync_10e5df2f041716900b0b9f1d7dab_track_5_delete" AFTER DELETE ON "goal_trash_relation_records" BEGIN INSERT INTO sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key) SELECT key FROM (SELECT json_array((SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1),'project_goals',(SELECT project_id FROM "sync_10e5df2f041716900b0b9f1d7dab_context" WHERE id=1)) AS key WHERE 1=1) WHERE (SELECT applying FROM sync_10e5df2f041716900b0b9f1d7dab_replica_state WHERE id=1)=0; END;
CREATE INDEX plugin_overview_rows_remind ON plugin_overview_rows(remind_at) WHERE remind_at IS NOT NULL;
CREATE INDEX library_artifacts_project_idx
    ON library_artifacts(project_id, created_at DESC, artifact_id);
CREATE INDEX library_artifact_versions_type_idx
    ON library_artifact_versions(artifact_type_id, schema_version, scope, lifecycle_state);
CREATE INDEX process_items_project_idx
    ON process_items(project_id, created_at DESC, artifact_id);
CREATE INDEX process_item_versions_type_idx
    ON process_item_versions(artifact_type_id, schema_version, scope, lifecycle_state);
CREATE INDEX events_project_idx ON events(project_id, seq);
CREATE INDEX context_edges_source_idx ON context_edges
    (scope_kind, scope_id, relation_type, json_extract(source_json, '$.module'), json_extract(source_json, '$.id'));
CREATE UNIQUE INDEX attention_entries_owned_subject_idx
      ON attention_entries(project_id, owner_plugin_uuid, subject_type, subject_id, reason);
CREATE INDEX attention_entries_owner_idx
      ON attention_entries(project_id, owner_plugin_uuid, entry_id);
CREATE INDEX attention_events_project_entry_idx
      ON attention_events(project_id, entry_id, at, event_id);
CREATE UNIQUE INDEX plugin_events_board_sequence ON plugin_events (project_id, sequence);
CREATE INDEX plugin_events_board_type_source
      ON plugin_events (project_id, event_type_id, type_version, source_plugin_id, sequence);
CREATE INDEX plugin_notifications_pending ON plugin_notifications (project_id, created_at) WHERE delivered_at IS NULL;
CREATE INDEX schedule_jobs_due_idx
      ON schedule_jobs(enabled, next_due_at);
CREATE INDEX material_recent_uses_caller_idx
  ON material_recent_uses(caller_kind, caller_id, sequence);
CREATE INDEX artifacts_replica_changes_key ON artifacts_replica_changes(key);
CREATE INDEX process_items_replica_changes_key ON process_items_replica_changes(key);
CREATE INDEX builder_replica_changes_key ON builder_replica_changes(key);
CREATE INDEX project_review_decisions_history ON project_review_decisions(project_id, recorded_at, decision_id);
CREATE INDEX project_approval_rules_scope ON project_approval_rules(project_id, scope_json, state, id);
CREATE INDEX project_approval_rules_order ON project_approval_rules(project_id, rule_order, id);
CREATE INDEX project_approvals_replica_changes_key ON project_approvals_replica_changes(key);
CREATE INDEX guidance_entries_project_idx ON guidance_entries(project_id, position, guidance_id);
CREATE INDEX guidance_revisions_project_idx ON guidance_revisions(project_id, guidance_id, revision DESC);
CREATE INDEX project_guidance_replica_changes_key ON project_guidance_replica_changes(key);
CREATE INDEX acceptance_checks_by_subject ON acceptance_checks (subject_no, requirement_id, clock);
CREATE INDEX acceptance_decisions_by_subject ON acceptance_decisions (subject_no, requirement_id, clock);
CREATE INDEX acceptance_replica_changes_key ON acceptance_replica_changes(key);
CREATE INDEX acceptance_goal_idx ON acceptance_criteria(goal_id);
CREATE INDEX goal_trash_relation_records_relation_idx
    ON goal_trash_relation_records(relation_id, restored_at);
CREATE INDEX sync_10e5df2f041716900b0b9f1d7dab_replica_changes_key ON sync_10e5df2f041716900b0b9f1d7dab_replica_changes(key);
CREATE INDEX schedule_conversation_tasks_enabled_idx
      ON schedule_conversation_tasks(enabled, updated_at);
CREATE INDEX schedule_conversation_turns_task_idx
      ON schedule_conversation_turns(task_id, created_at);
CREATE INDEX sync_25a8ae761df2139b5bf49065902f_replica_changes_key ON sync_25a8ae761df2139b5bf49065902f_replica_changes(key);
CREATE INDEX sync_8443e8fac51a4437697f7ff8576e_replica_changes_key ON sync_8443e8fac51a4437697f7ff8576e_replica_changes(key);
CREATE INDEX sync_a497a71345c377679586e3a78983_replica_changes_key ON sync_a497a71345c377679586e3a78983_replica_changes(key);
CREATE INDEX sync_deb6de91d94caad3d5d8deb22632_replica_changes_key ON sync_deb6de91d94caad3d5d8deb22632_replica_changes(key);
CREATE INDEX sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes_key ON sync_fe960bdda7f1f02f1c6e05d1fbbf_replica_changes(key);
CREATE INDEX risk_links_subject_idx ON risk_links(subject_kind, subject_id);
CREATE INDEX risk_events_risk_idx ON risk_events(risk_id, at);
CREATE INDEX surface_corrections_replica_changes_key ON surface_corrections_replica_changes(key);
CREATE INDEX attention_replica_changes_key ON attention_replica_changes(key);
CREATE INDEX sync_47ab0a2905b410a4f9874864f8e8_replica_changes_key ON sync_47ab0a2905b410a4f9874864f8e8_replica_changes(key);
CREATE INDEX goals_ready_idx ON goals(definition_state, decomposition_state, validity_state, fulfillment_state);
CREATE INDEX goals_trash_idx ON goals(trashed_at);
CREATE INDEX goals_archive_idx ON goals(archived_at);
CREATE INDEX relations_from_idx ON goal_relations(from_goal_id, state);
CREATE INDEX relations_to_idx ON goal_relations(to_goal_id, state);
CREATE UNIQUE INDEX goal_trash_one_open_per_goal
    ON goal_trash_records(goal_id)
    WHERE restored_at IS NULL;
CREATE INDEX goal_trash_records_goal_idx
    ON goal_trash_records(goal_id, restored_at, trashed_at);
CREATE INDEX goal_event_types_goal_idx
    ON goal_event_types(goal_id, type_id, type_version);
CREATE INDEX goal_work_events_goal_seq_idx
    ON goal_work_events(goal_id, journal_seq);
CREATE INDEX goal_event_progress_summaries_goal_idx
    ON goal_event_progress_summaries(goal_id, recorded_at);
CREATE INDEX goal_event_concerns_goal_idx
    ON goal_event_concerns(goal_id, status);
CREATE INDEX goal_event_decision_requests_goal_idx
    ON goal_event_decision_requests(goal_id, status);
CREATE INDEX goal_event_applied_decisions_goal_idx
    ON goal_event_applied_decisions(goal_id, recorded_at);
CREATE INDEX goal_event_closures_goal_idx
    ON goal_event_closures(goal_id, recorded_at);
CREATE INDEX goal_tree_proposals_project_idx
    ON goal_tree_proposals(root_goal_id, state, created_at DESC, proposal_id);
CREATE INDEX goal_tree_proposals_supersedes_idx
    ON goal_tree_proposals(supersedes_proposal_id);
CREATE INDEX goal_tree_proposal_items_proposal_idx
    ON goal_tree_proposal_items(proposal_id, ordinal, item_id);
CREATE INDEX goal_tree_proposal_items_project_idx
    ON goal_tree_proposal_items(state, item_id);
CREATE INDEX goal_tree_item_effects_proposal_idx ON goal_tree_item_effects(proposal_id, item_id, created_at, effect_id);
CREATE INDEX schedule_plugin_reminders_owner ON schedule_plugin_reminders(plugin_id, installation_id);
CREATE INDEX feed_out_rules_project_enabled_idx
      ON feed_out_rules(enabled, created_at, rule_id);
CREATE INDEX feed_items_project_updated_idx
      ON feed_items(disposition, source_updated_at DESC);
CREATE UNIQUE INDEX feed_items_project_source_external_idx
      ON feed_items(source_id, external_id)
      WHERE source_id IS NOT NULL AND external_id IS NOT NULL;
CREATE UNIQUE INDEX feed_items_project_signal_idx
      ON feed_items(signal_id) WHERE signal_id IS NOT NULL;
CREATE INDEX feed_materials_project_item_idx
      ON feed_materials(item_id, updated_at DESC, material_id);
CREATE INDEX feed_item_events_project_item_idx
      ON feed_item_events(item_id, at, event_id);
CREATE INDEX feed_sources_project_updated_idx
      ON feed_sources(updated_at DESC, source_id);
CREATE INDEX source_events_project_source_idx
      ON source_events(source_id, at, event_id);
CREATE INDEX signals_project_source_observed_idx
      ON signals(source_id, observed_at DESC, signal_id);
CREATE INDEX signal_events_project_source_idx
      ON signal_events(source_id, at, event_id);
CREATE INDEX listener_deliveries_recovery_idx
      ON listener_deliveries(source_id, state, updated_at, raw_event_id);
CREATE INDEX feed_source_runs_project_source_idx
      ON feed_source_runs(source_id, started_at DESC);
CREATE INDEX coding_sessions_updated_idx
      ON coding_sessions(updated_at DESC, session_id);
CREATE INDEX risk_items_status_idx ON risk_items(status, updated_at);
PRAGMA user_version=1;
COMMIT;
