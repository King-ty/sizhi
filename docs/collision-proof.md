# 在对撞工作台检查形式化草案

司直可以把结构化规则或受支持的 Lean 纯函数，与锁定上游模型的 `expected` 函数放在同一命题里检查。请先由人或外部 Agent 完成中文草案的形式化，核对条件、例外、单位、模型版次和比较方向。通过检查只说明这组形式化表达式满足所列命题。法条文字、事实认定和现实适用仍需另行核对。

## 使用

1. 在工作台选单个目标、逐模型对照或整体组合。核对每个模型的参数绑定、固定值及结果转换。重复的模型可以有不同绑定。
2. 选择冲突口径。默认只把成立和不成立互换计作冲突。严格等价要求三个状态全都相同。两个单向口径只排除指定方向。
3. 选择“证明当前草案”。有数值变量时，先明确确认所有数值都是已知非负整数。数值不设上界。`Option Nat` 的变量只在 `some n` 分支，固定空值按 `none` 处理。
4. 查看三部分结果。内核只对列出的命题负责。搜索覆盖记录实际运行的场景。反例给出具体输入、模型输出、草案结论和比较关系。逐模型需要所有目标都通过。整体组合只比较根结论。
5. 可下载 Markdown 或 JSON。重放时，网页高级选项或命令行读取原始输入、重新构造命题并检查摘要。保存的结论不会被当成已检查的事实。报告含输入和规则，分享前请自行脱敏。

```sh
sizhi prove workspace.json --strict-equivalence
sizhi prove workspace.json --template > draft.lean
sizhi prove workspace.json --lean draft.lean --known-nat --z3 --offline > report.json
sizhi prove --replay report.json --markdown
```

`--limit` 控制辅助实算数量，默认 256，最多 20000。`--timeout-ms` 控制每个组件的一轮调用，默认 45000，最多 180000。取消可用页面按钮或 Ctrl+C。退出码 0 表示本轮所有待证命题通过，1 表示有实算反例，2 表示输入或运行错误、取消或等待授权，3 表示未证明且未确认反例。`sizhi collide` 仍可直接运行场景比较。

## Lean 模板

司直提供 `SizhiProof` 和 `open CnLaw.Organization`。模板入口必须为 `draft`，参数按工作区变量顺序命名 `x0`、`x1` 等。可在前面定义不递归的纯辅助函数。下面的两个例子各自独立。

```lean
def bothConditions (a b : FactStatus) : FactStatus := FactStatus.and a b
def draft (x0 x1 : FactStatus) : FactStatus := bothConditions x0 x1
```

```lean
def late (n : Nat) : FactStatus := FactStatus.ofBool (decide (20 < n))
def draft (x0 : Nat) : FactStatus := late x0
```

模板只支持显式类型 `FactStatus` 与 `Nat`、变量、三值常量、自然数字面量、括号、此前定义的函数、`FactStatus.and/or/not` 和上例的可判定自然数比较。也支持 `SizhiProof` 里的 `yes/no/unknown`、`both/either/invert/implies`、`below/above/atMost/atLeast/equal`。最外层可使用 `branches` 或 `legacy` 与固定三值结果。例外优先。规则 v1 仍保留旧的未核实行为。

只解析上述纯函数子集并按类型展开到规则表达式，宿主固定目标和量词。未开放任意 Lean 项目或源码执行。不能提供导入、宏、递归、I/O、`sorry`、公理、策略或另一个证明入口。自定义函数覆盖本次草案表达式，原表单的变量、单位与模型映射仍然有效。无效模板会报错，不会跳过模板改证其他规则。

## 复核方式与边界

- 使用锁定 Lean 4.36.0 的 `leanexport` 导出原定义、依赖及支持引理。对照索引中的上游提交、按序声明名和模型签名摘要。程序固定证明索引与求解器摘要，索引固定脚本、WASM 和声明摘要。索引不含草案结论。
- 从空环境重放声明，拒绝不安全、部分定义与未获准的公理。允许 `propext`、`Classical.choice`、`Quot.sound`。重查构造子和递归子。仅在内核接受新定理且定理的类型及证明项都与本次生成值一致时标记通过。
- `goal`、`proposition`、`strategy`、版本、映射和摘要构成可复算记录。策略含定义化简、已证引理、自然数阈值换写和最多 8 个三值变量的有限分支。三值分支的证明由内核逐支检查。自然数分支不会靠有限抽样取得证明。
- 当前收录返回 `FactStatus` 或 `Bool` 且参数属于 `FactStatus`、`Bool`、`Nat`、`Option Nat`、`Int` 的标量模型。可固定布尔和带符号整数。数值变量仅支持已确认的自然数，且单位不变。结构体投影、非恒等换算、受限数值和其他返回类型可继续走实算。某个模型可载入不保证所有命题都能自动证明。
- 每次任务使用独立工作线程，WASM 线性内存上限 512 MiB。首用按需取得组件，浏览器按内容摘要缓存，已加载的页面可断网复用。缓存不可用时仍可使用完整离线包。没有把网页离线重启或永久持久化作为前提。草案与用户函数留在本机。
- 未证明时，若选了 Z3，则以 0 至 1000 的数值域分别生成三个草案结论的候选，再和阈值、邻点、固定阶梯去重。每组回到原版模型及规则实算。`unsat`、求解失败、组件缺失、无冲突样本、超时或取消均不能提升为 Lean 证明。`hit` 只确认一组具体反例。

## 从源码复验

先按 README 构建模型与 WASM，再在同一环境执行。`SIZHI_LEAN_KERNEL_SOURCE` 可指向与工具链提交一致的干净 Lean 4 源码检出。未指定时仅在构建时拉取锁定源码。用户运行不需安装 Lean。

```sh
npm run build:proof
npm run verify:proof
npm run verify:resources -- --full
npm run test:e2e -- proof.spec.ts
npm run package:local -- --profile full
npm run verify:exe -- --profile full
```

`tests/lean/Collision.lean` 含七个手写定理。示例 `missingCondition` 和 `restoredCondition` 检查两项三值条件。`exactly21or22` 和 `noConflictAt20` 限于计期工作日已知且延期条件明确为否。虚构阈值 22 在这个分支恰好产生 21、22 两处差异。对所有天数的刻画来自手写定理。普通搜索找到两个样本时，只能报告这两个已确认的样本。
