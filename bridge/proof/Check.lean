/- Appended to the pinned replay implementation by scripts/build-proof.mjs.
   No source elaboration, tactics or arbitrary declaration names here. -/
open Lean
namespace SizhiKernel

/-- Raw declarations record exact identities for cross-pack deduplication.
A checked proof never changes either this map or the replay environment. -/
public structure Loaded where
  env : Kernel.Environment
  accepted : Std.HashMap Name ConstantInfo

/-- Small sessions keep a whole pack for reuse. Larger combinations keep
only the requested model bindings, the proof vocabulary and their transitive
dependencies. The kernel still replays each retained declaration. -/
private partial def project (fresh : Std.HashMap Name ConstantInfo) (selection : String) :
    IO (Std.HashMap Name ConstantInfo) := do
  if selection.isEmpty then return fresh
  let .ok slots := (Json.parse selection).bind (fromJson? (α := Array Nat))
    | throw (.userError "bad model selection")
  if slots.isEmpty then throw (.userError "empty model selection")
  let mut todo := []
  for id in slots do
    for tag in ["m", "r"] do
      let n := Name.str `SizhiModel (tag ++ toString id)
      unless fresh.contains n do throw (.userError "missing model binding")
      todo := n :: todo
  for (n, _) in fresh do
    if n.getPrefix == `SizhiProof then todo := n :: todo
  return collect todo {}
where
  collect (todo : List Name) (keep : Std.HashMap Name ConstantInfo) :
      Std.HashMap Name ConstantInfo := Id.run do
    let n :: tail := todo | return keep
    if keep.contains n then return collect tail keep
    let some ci := fresh[n]? | return collect tail keep
    let mut more := tail
    for dep in ci.getUsedConstantsAsSet do more := dep :: more
    if let .inductInfo i := ci then more := i.all ++ more
    if let .quotInfo _ := ci then more := `Eq :: more
    return collect more (keep.insert n ci)

@[export sizhi_extend]
public def extendBase (previous : Loaded) (input : String) (selection : String := "") : IO Loaded := do
  let buffer ← IO.mkRef ({ data := input.toUTF8 } : IO.FS.Stream.Buffer)
  let parsed ← LeanExport.parseStream (IO.FS.Stream.ofBuffer buffer)
  let mut fresh : Std.HashMap Name ConstantInfo := {}
  for (n, ci) in parsed.constMap.toList do
    if ci.isUnsafe || ci.isPartial then throw (.userError "unsafe dependency")
    if let .axiomInfo _ := ci then
      unless [`propext, `Classical.choice, `Quot.sound].contains n do
        throw (.userError "unapproved axiom")
    if let some old := previous.accepted[n]? then
      unless old == ci do throw (.userError "inconsistent declaration")
    else
      fresh := fresh.insert n ci
  let chosen ← project fresh selection
  let env ← Kernel.BrowserReplay.replay chosen previous.env
  let accepted := chosen.fold (fun acc n ci => acc.insert n ci) previous.accepted
  unless (env.find? `SizhiProof.Agrees).isSome && (env.find? `SizhiVerified).isNone do
    throw (.userError "wrong proof environment")
  return ⟨env, accepted⟩

@[export sizhi_open]
public def loadBase (input : String) (selection : String := "") : IO Loaded := do
  let base ← mkEmptyEnvironment
  extendBase ⟨base.toKernelEnv, {}⟩ input selection

private def status := mkConst `CnLaw.Organization.FactStatus

private def vocabulary : List String :=
  ["yes", "no", "unknown", "boolYes", "boolNo", "boolean", "known", "missing", "signed", "negative", "scaleNat", "scaleInt",
   "both", "either", "invert", "implies", "choose", "legacy", "branches",
   "below", "above", "atMost", "atLeast", "equal",
   "vNull", "vBool", "vNat", "vInt", "vString", "vFin", "vChoice",
   "itemNil", "itemCons", "vArray", "pairNil", "pairCons", "vObject",
   "runBridge", "fixed", "resultNil", "resultCons", "bundle"]

private partial def term (base : Kernel.Environment) (arity : Nat) (j : Json) : Except String Expr := do
  let nodes ← j.getArr?
  let tag ← (← j.getArrVal? 0).getStr?
  if tag == "x" || tag == "nat" then
    let k ← (← j.getArrVal? 1).getNat?
    unless nodes.size == 2 do throw "invalid literal"
    if tag == "nat" then return mkNatLit k
    unless k < arity do throw "unbound variable"
    return mkBVar (arity - 1 - k)
  if tag == "text" then
    unless nodes.size == 2 do throw "invalid text"
    return mkStrLit (← (← j.getArrVal? 1).getStr?)
  if tag == "runner" then
    let id ← (← j.getArrVal? 1).getNat?
    let name := Name.str `SizhiModel s!"r{id}"
    unless nodes.size == 2 && (base.find? name).isSome do throw "missing runner"
    return mkConst name
  let model := tag == "model"
  let name ← if model then do
      let id ← (← j.getArrVal? 1).getNat?
      pure (Name.str `SizhiModel s!"m{id}")
    else do
      unless vocabulary.contains tag do throw "unknown operator"
      pure (Name.str `SizhiProof tag)
  let children := nodes.extract (if model then 2 else 1) nodes.size
  return mkAppN (mkConst name) (← children.mapM (term base arity))

private def goalFor (base : Kernel.Environment) (q : Json) : Except String (Expr × Bool × Nat) := do
  let domains ← (← q.getObjVal? "domains").getArr?
  let mode ← (← q.getObjVal? "mode").getNat?
  let kind ← (← q.getObjVal? "kind").getStr?
  unless mode ≤ 3 && (kind == "all" || kind == "example" && domains.isEmpty) do
    throw "unsupported goal"
  let draft ← term base domains.size (← q.getObjVal? "draft")
  let target ← term base domains.size (← q.getObjVal? "target")
  let rel := if kind == "all" then `SizhiProof.Agrees else `SizhiProof.Differs
  let bridge := target.isAppOf `SizhiProof.bundle
  if bridge && (kind != "all" || mode != 3) then throw "expected strict universal goal"
  let mut body := if bridge then mkApp2 (mkConst `SizhiProof.Verified) draft target
    else mkApp3 (mkConst rel) (mkNatLit mode) draft target
  let mut count := 0
  for d in domains.reverse do
    let t ← d.getStr?
    let domain ← match t with
      | "tri" => pure status
      | "nat" => pure (mkConst `Nat)
      | "int" => pure (mkConst `Int)
      | "bool" => pure (mkConst `Bool)
      | "string" => pure (mkConst `String)
      | _ => throw "unknown domain"
    if t == "tri" then count := count + 1
    body := mkForall `x .default domain body
  return (body, kind == "all", count)

/-- Read only the head of a generated model declaration. Every proposal is
checked against the original, unsimplified goal by the Lean kernel below. -/
private def modelComparison (base : Kernel.Environment) (call : Expr) : Option Expr := do
  let .const name _ := call.getAppFn | none
  guard (name.getPrefix == `SizhiModel)
  let projected ← (← base.find? name).value?
  guard (projected.isAppOf `CnLaw.LegalModel.expected)
  let #[_, .const binding _] := projected.getAppArgs | none
  let record ← (← base.find? binding).value?
  guard (record.isAppOf `CnLaw.LegalModel.mk)
  let some (.const function _) := record.getAppArgs.back? | none
  let body ← (← base.find? function).value?
  let applied := (mkAppN body call.getAppArgs).headBeta
  guard (applied.isAppOf `Decidable.decide)
  let #[proposition, _] := applied.getAppArgs | none
  guard (proposition.isAppOf `LT.lt)
  let #[.const `Nat _, _, lhs, rhs] := proposition.getAppArgs | none
  guard (rhs == mkNatLit 0 || rhs == .lit (.natVal 0))
  return lhs

/-- Proposals only. The kernel must check the full theorem, including all binders. -/
private partial def propose (base : Kernel.Environment) (goal : Expr) (strategy : String) : Option Expr := do
  if let .forallE n ty body bi := goal then
    if ty == status && strategy == "split" then
      let branch := fun x => propose base (body.instantiate1 (mkConst x)) strategy
      return mkApp4 (mkConst `SizhiProof.splitStatus) (mkLambda n bi ty body)
        (← branch `SizhiProof.yes) (← branch `SizhiProof.no) (← branch `SizhiProof.unknown)
    return mkLambda n bi ty (← propose base body strategy)
  if goal.isAppOf `SizhiProof.Verified then
    guard (strategy == "bundle")
    let #[expected, _] := goal.getAppArgs | none
    return mkApp (mkConst `SizhiProof.checkedBundle) expected
  guard (strategy != "bundle")
  let #[mode, draft, target] := goal.getAppArgs | none
  match strategy with
  | "ltZero" =>
    guard (target.isAppOf `SizhiProof.boolean)
    let #[call] := target.getAppArgs | none
    let lhs ← modelComparison base call
    return mkApp3 (mkConst `SizhiProof.negativeAgreement) mode call (mkApp (mkConst `SizhiProof.ltZero) lhs)
  | "hit" => return mkConst `SizhiProof.hit
  | "split" => return mkConst `SizhiProof.checked
  | "successor" =>
    let cmp ← draft.getAppArgs[0]?
    guard (cmp.isAppOf `SizhiProof.atLeast)
    let #[n, k] := cmp.getAppArgs | none
    let .lit (.natVal (b+1)) := k | none
    return mkApp3 (mkConst `SizhiProof.successor) mode n (mkNatLit b)
  | _ => return mkApp2 (mkConst (.str `SizhiProof strategy)) mode target

@[export sizhi_prove]
public def check (loaded : Loaded) (query : String) : IO String := do
  let base := loaded.env
  let .ok (goal, all, count) := (Json.parse query).bind (goalFor base) | return "invalid"
  let attempts := if all then ["bundle", "ltZero", "self", "positive", "original", "successor", "split"] else ["hit"]
  for strategy in attempts do
    if strategy == "split" && count > 8 then continue
    let some proof := propose base goal strategy | continue
    let thm := Declaration.thmDecl { name := `SizhiVerified, levelParams := [], type := goal, value := proof }
    match base.addDeclCore 0 0 thm (cancelTk? := none) with
    | .error _ => continue
    | .ok env =>
      if let some (.thmInfo checked) := env.find? `SizhiVerified then
        if checked.type == goal && checked.value == proof then return strategy
  return "unsolved"

end SizhiKernel

public def main (args : List String) : IO Unit := do
  let data :: files := args | throw (.userError "expected environment + queries")
  let queries :: more := files.reverse | throw (.userError "missing queries")
  let mut base ← SizhiKernel.loadBase (← IO.FS.readFile data)
  for file in more.reverse do
    base ← SizhiKernel.extendBase base (← IO.FS.readFile file)
  for q in (← IO.FS.readFile queries).splitOn "\n" do
    if !q.isEmpty then IO.println (← SizhiKernel.check base q)
