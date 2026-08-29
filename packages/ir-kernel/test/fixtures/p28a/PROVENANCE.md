# Provenance: P28-A IR Kernel Reference Fixtures & Golden Vectors

- **Source Zip**: `/home/bliss/GoogleDrive/AI Workspace/10_Projects/Less Code/20_Work/Phase_03/P28/P28-A/artifacts/Less_Code_Research_Phase_03_P28A_IR_Kernel_Prototype_2026-08-17.zip`
- **Source Zip SHA-256**: `e97dcc944cfcc6844d02786c49aefb7f617df997b3eb0e3c16507053f776f82e`
- **Extraction Date**: `2026-08-29`

> Golden vectors from the accepted Phase 3 release evidence (run P28-A, mutation-validated by P40-B). The TypeScript kernel must reproduce the canonical hashes recorded here exactly. Do not edit these files.

## File Inventory and Checksums (SHA-256)

### Fixture Inputs (`fixtures/`)
- `8ca9afdc02c30fe6d79c35cfb337c1a1d8020275e684fa062654ce120b8e9244`  `fixtures/purchase-approval.full.yaml`
- `ce508568bf04aa5a898bc1becd1dc16da90a1f1f0a18d4e25c295d8bb48ce646`  `fixtures/operation-plan.json`
- `f52d43bac44069317c75ac99b9b43e25fff9b9049a2bd42a5704f468aaf89b48`  `fixtures/stable-ids.json`
- `4a9db4322fb1fc81e4314995fc53d2b5b360f91fa57a5dffd22f1f2564b21f95`  `fixtures/source/package.yaml`
- `d22c7aa9312b855e0929c8229aecaa14b002f5e9677899f30c98a8c06dffde67`  `fixtures/source/objects/code/calculate-total.yaml`
- `79efe987acaa965b6086482ad3dde9da7e265762e280335e2011f6acd914ec6d`  `fixtures/source/objects/collab/reviewer-note.yaml`
- `72691150468d440a5e5536a349a0c9ff51d2274389230e976b3135b86e1da15e`  `fixtures/source/objects/domain/approval.yaml`
- `07b41d4d606811687f3e23de08a0c5b60a3f94bed2c70c539d24672593f06861`  `fixtures/source/objects/domain/line-item.yaml`
- `03f5eb08701e53abbf33e6db6a94f38f1a601c73ffb0a5aaa696c66a517db21a`  `fixtures/source/objects/domain/purchase-request.yaml`
- `ce227d56abfec875754e9e1f9859f70d15727026e6843d8881bd1c8df3f33659`  `fixtures/source/objects/domain/user.yaml`
- `1eaa7b515289e23807411811cf13c446e9c3a36f0e3a70ec732fae3d728692bc`  `fixtures/source/objects/domain/vendor.yaml`
- `68049f5d04c85292310a80ecfa8b623b7db44f3813fe71a4f57af906b900fb23`  `fixtures/source/objects/integration/vendor-connector.yaml`
- `29bfb8ca06a489fc67b140b121b92d354b5777f0052c6dee6a93553a9f4b7776`  `fixtures/source/objects/policy/tenant-policy.yaml`
- `65d47c7bebb3aedc009b38e6302c6605512ff17cadcb6f2bc53d5db7b29e97d9`  `fixtures/source/objects/workflow/amount-approval.yaml`
- `8ca9afdc02c30fe6d79c35cfb337c1a1d8020275e684fa062654ce120b8e9244`  `fixtures/compatibility/new-reader_old-writer_kind-v1.yaml`
- `6317474f0911ddf74b3aa7648572c59a28bb455d8c434ab3668bdbc72445319f`  `fixtures/compatibility/old-reader_new-writer_kind-v2.yaml`
- `da4216ddbbff1e252fb69a03af6f81e3347249d401e68874a4b6e0563386b693`  `fixtures/compatibility/old-reader_new-writer_optional-extension.yaml`
- `d749a1d8de0693807264cf998e7f82081c058d8c56a2ce5d59b21dfaf3e5ad0a`  `fixtures/compatibility/old-reader_new-writer_required-extension.yaml`

### Recorded Output Evidence (`raw/`)
- `a3fd15b9c6280281ec0b1bfa5bcfc3d99f12a5f0bf5f1dfa98cafa88db1a1e66`  `raw/canonical_hashes.json`
- `0b85b7e2c7eb454ecb99e64c143fdeafae1abec871b0932a8d65b79a798e189b`  `raw/decimal_results.json`
- `59c9889056afdc033a2041101a58b6f2069892523e899d4b3cea3730a7a60507`  `raw/compatibility_results.json`
- `f83f82da8a798c6629a31775f2e6e529026ebacd4931954c1ab090123645cfd8`  `raw/operation_results.json`
- `3b8e60f2e6d11d6f359ab0e6d23c2739240d3096cd937a9b2680417e270538a5`  `raw/fixture_inventory.json`
- `2e650784480a1569ea5b381c6c5b2a064c30aafde0346993022827178f8f03a9`  `raw/test_results.json`
- `8ac188fc30d5673f617a6fa37ee0f37f9c0c6a43073b0b50cf698b5fe89d4428`  `raw/compiler_input.json`
- `8ac188fc30d5673f617a6fa37ee0f37f9c0c6a43073b0b50cf698b5fe89d4428`  `raw/reproduced_compiler_input.json`
- `58709d10da20d53ef241acaeb2b8033bb27727337066e946f930b1cc30e3fa7c`  `raw/branch_records.json`
- `0aa5fb440b9d1c97c72761588d826c582ef1caf2060fd22a45ee8550c54f8160`  `raw/decision_closure.json`
- `825da8dcf9a85550c71280e4faea54ea4813f12bdadb32b3ed172ebbc7a47a49`  `raw/proof_obligations.json`
- `ef97b501e2df00acd8c2743fab8dbdcf42259d8a551901397705a5611d803c65`  `raw/baseline_fingerprint.json`
- `469f1409eb9415a6dd093dbc8f7de46af84a33ecc276c7f312a7ca52a78164d2`  `raw/baseline_fingerprint_current.json`
- `b865eb3d45c5fb4df1d7223687da3d2f1246abe33a456a9079364fcfc668be04`  `raw/baseline_fingerprint.txt`
- `ce96956d47566f3035d9b932b6db6c9d3976b05804c1cb573b1d3f2cc536ffb4`  `raw/runtime_versions.json`
- `657272ff4f297761410304114ed5f30d07c207daabccde365ac6c1d93ba46e1b`  `raw/runtime_versions_current.json`
- `5b7d78265233b8f1ba3e00e2ffc6e73f62dc10b6fa778a80de91cb4839aa45dd`  `raw/test_output.txt`
- `1a5304380f9a331efc7194f36314fdc843405c0e834d3fe0eab8a71daf10a448`  `raw/reproduction_output.txt`
- `6f022a0a6ef53d594f0109b0e31f9dd368eb1343e05f0f7724be71184b2dee37`  `raw/reproduction_output_current.txt`

### Reference Implementation Source (`reference/`)
- `b24e4f4fc53be283de34e2d2de5c72d51ff37801adb6764a382095a839e186bb`  `reference/lc_ir/__init__.py`
- `c553766fb9735be46d44d78194b3f670faa57428550eca36bb602e47a6f3834f`  `reference/lc_ir/canonical.py`
- `7ff4c941c4102c9c58c3046727e9517ed13dae815caee4c607f273beb9a1ebe5`  `reference/lc_ir/cli.py`
- `2c3053742ddb5fe03d8b3cab85a15b9c7c01cc0fc3529beab9fc2c141a6f49b6`  `reference/lc_ir/compiler.py`
- `7aa7a705d8dfdf3520888680b873c4399990e579a5ebe8ea35d97957413f073a`  `reference/lc_ir/decimal_value.py`
- `90a5aa8bed7ba0aa0f66306901c7f8ba42ba8d7fb2bad91caf8421aa28fb3d91`  `reference/lc_ir/errors.py`
- `39452ae9a39530a36b1a2dec9fdc1347ca3e47eedf223135676cff9ee6e07ffb`  `reference/lc_ir/kernel.py`
- `1e411ad041e02db361b633edc898626c5f91d68bcff7741429cb413afb0807bb`  `reference/lc_ir/registry.py`
- `8c3078575b5dc8724e244f3ed64f08d09d5fb78d75b24c43d92b5fd9501f6258`  `reference/lc_ir/source_tree.py`
- `191fb79f865fccf625dfa25ccaae0e85738f383d97f6c12df6eeb991d3fc89a3`  `reference/tests/run_tests.py`
- `e50f7126ef3bf740649ced727fe457431f648fc848980df776aef2092192d7b8`  `reference/tests/test_ir_kernel.py`

### Schemas (`schemas/`)
- `a94d7cc5b690d2f437cc9eb62e5be3fa9ee98efbd9629a95a3b4d48f1cc02006`  `schemas/compiler-input.schema.json`
- `84548dc660c71da111698b2b12dcb10d1c3caa8f37e0ed67dd5b86b936acf9f6`  `schemas/kernel-envelope.schema.json`
- `810b96994146a0fb7a839031c966f3589485b0502cf0d803a5cd07ec9f11fa4e`  `schemas/kinds/approval-1.0.0.json`
- `d56067ce637965db008ef9bdc6242dc9ab3299b9946a1517366cc6b4d7e85a94`  `schemas/kinds/approval-workflow-1.0.0.json`
- `342f7d8fb287c7ed70c41e22c2bad6a84cf5c324a723a7579b20f16cc6790259`  `schemas/kinds/calculation-task-1.0.0.json`
- `c981fcfa0d88e20714312c9d8cbf8244ec8a1d2e09e9745e403bebfa6eccdd07`  `schemas/kinds/line-item-1.0.0.json`
- `66b5aa461357a01e0cbd9fb646f20fcbc93d100c5697aaeec7b5e6cfc5696df4`  `schemas/kinds/purchase-request-1.0.0.json`
- `0a9fbdd88e8a84cc735884e05a8aae0ab0e704d0dcb42ac7a90b7cd66ba59809`  `schemas/kinds/secret-ref-connector-1.0.0.json`
- `a865c344378c6e57fc86825f5bacbf09c3e5f30bfe699140723ae885f3b178b8`  `schemas/kinds/tenant-policy-1.0.0.json`
- `2015b0484195dfd7ca5fee61663b27e7eb958f3883705e0961b0d1da98cdc7b3`  `schemas/kinds/text-note-1.0.0.json`
- `b888f94ddbcf67b9e40a357f1704b110e8083306217322fdf67d00804866e4ad`  `schemas/kinds/user-1.0.0.json`
- `fec497c08e64377e93e02a1c9dff3307ab1873e475bc896436c31081d56bc020`  `schemas/kinds/user-1.1.0.json`
- `b888f94ddbcf67b9e40a357f1704b110e8083306217322fdf67d00804866e4ad`  `schemas/kinds/vendor-1.0.0.json`
- `ad84c3ee6218626c902156a77d6a6f367dabf8a8eef57f447752b51b842d5d0f`  `schemas/extensions/audit-1.0.0.json`
- `431988dcc07bbf2af87d0a15a2f7a483ba939c41d097dbbc512772cd3a3382a9`  `schemas/extensions/audit-1.1.0.json`
- `d1cba8f35bd481ccce9063056828f662b8649f5c421fd6d8335a68ff0bff166d`  `schemas/extensions/uihint-1.0.0.json`
