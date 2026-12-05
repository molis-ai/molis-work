# BL-sandbox-schema-required

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-sandbox-schema-required | `JsonSchema.required` 与 `properties` 在类型上是可选（`packages/contracts/src/platform/json.ts`，`required?: string[]`），检查 `assertSchema`（`packages/plugin-sdk/src/json-schema.ts`）却对 `type: 'object'` 两者都要求必填：缺 `properties` 报 `invalid_schema`（「Objects require properties」），缺 `required` 报「Object required must name unique declared properties」。手写 schema 的人照类型写会过 `tsc`、过不了检查。要做的二选一：类型改成对象分支必填（按 `type` 区分的联合），或检查改成缺省当空；选哪个看创作台生成的和现有手写 schema 的写法，改合同走 `CONTRACT-CHANGES.md`。原先指的 `plugin-sandbox` 包与 `SandboxSchema` 已随第 113 批 X-2a（#2574）删除、换成这一份，缺口原样跟了过来 | 第 14 批 A 段交办；12-04 统筹复核时按 #2574 后的位置改写 | 已知缺口 | 没有人报过实际踩到；改类型会动公开合同快照（`tooling/gates/api/contracts/platform/json.txt`） | 无 | 低 | X 线（随 `113-5` ⑤ 一起修，波 3 出口前） |
