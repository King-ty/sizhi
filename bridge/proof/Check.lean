/- Appended to the pinned replay implementation by scripts/build-proof.mjs.
   No source elaboration, tactics or arbitrary declaration names here. -/
open Lean
namespace SizhiKernel

@[export sizhi_open]
public def loadBase (input : String) : IO Kernel.Environment := do
  let buffer ← IO.mkRef ({ data := input.toUTF8 } : IO.FS.Stream.Buffer)
  let parsed ← LeanExport.parseStream (IO.FS.Stream.ofBuffer buffer)
  for (n, ci) in parsed.constMap.toList do
    if ci.isUnsafe || ci.isPartial then throw (.userError "unsafe dependency")
    if let .axiomInfo _ := ci then
      unless [`propext, `Classical.choice, `Quot.sound].contains n do
        throw (.userError "unapproved axiom")
  let base ← mkEmptyEnvironment
  let env ← Kernel.BrowserReplay.replay parsed.constMap base.toKernelEnv
  unless (env.find? `SizhiProof.Agrees).isSome && (env.find? `SizhiVerified).isNone do
    throw (.userError "wrong proof environment")
  return env

private def status := mkConst `CnLaw.Organization.FactStatus

private def vocabulary : List String :=
  ["yes", "no", "unknown", "boolYes", "boolNo", "boolean", "known", "missing", "signed", "negative",
   "both", "either", "invert", "implies", "choose", "legacy", "branches",
   "below", "above", "atMost", "atLeast", "equal"]

private partial def term (arity : Nat) (j : Json) : Except String Expr := do
  let nodes ← j.getArr?
  let tag ← (← j.getArrVal? 0).getStr?
  if tag == "x" || tag == "nat" then
    let k ← (← j.getArrVal? 1).getNat?
    unless nodes.size == 2 do throw "invalid literal"
    if tag == "nat" then return mkNatLit k
    unless k < arity do throw "unbound variable"
    return mkBVar (arity - 1 - k)
  let model := tag == "model"
  let name ← if model then do
      let id ← (← j.getArrVal? 1).getNat?
      pure (Name.str `SizhiModel s!"m{id}")
    else do
      unless vocabulary.contains tag do throw "unknown operator"
      pure (Name.str `SizhiProof tag)
  let children := nodes.extract (if model then 2 else 1) nodes.size
  return mkAppN (mkConst name) (← children.mapM (term arity))

private def goalFor (q : Json) : Except String (Expr × Bool × Nat) := do
  let domains ← (← q.getObjVal? "domains").getArr?
  let mode ← (← q.getObjVal? "mode").getNat?
  let kind ← (← q.getObjVal? "kind").getStr?
  unless mode ≤ 3 && domains.size ≤ 64 && (kind == "all" || kind == "example" && domains.isEmpty) do
    throw "unsupported goal"
  let draft ← term domains.size (← q.getObjVal? "draft")
  let target ← term domains.size (← q.getObjVal? "target")
  let rel := if kind == "all" then `SizhiProof.Agrees else `SizhiProof.Differs
  let mut body := mkApp3 (mkConst rel) (mkNatLit mode) draft target
  let mut count := 0
  for d in domains.reverse do
    let t ← d.getStr?
    unless t == "tri" || t == "nat" do throw "unknown domain"
    if t == "tri" then count := count + 1
    body := mkForall `x .default (if t == "tri" then status else mkConst `Nat) body
  return (body, kind == "all", count)

/-- Proposals only. The kernel must check the full theorem, including all binders. -/
private partial def propose (goal : Expr) (strategy : String) : Option Expr := do
  if let .forallE n ty body bi := goal then
    if ty == status && strategy == "split" then
      let branch := fun x => propose (body.instantiate1 (mkConst x)) strategy
      return mkApp4 (mkConst `SizhiProof.splitStatus) (mkLambda n bi ty body)
        (← branch `SizhiProof.yes) (← branch `SizhiProof.no) (← branch `SizhiProof.unknown)
    return mkLambda n bi ty (← propose body strategy)
  let #[mode, draft, target] := goal.getAppArgs | none
  match strategy with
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
public def check (base : Kernel.Environment) (query : String) : IO String := do
  let .ok (goal, all, count) := (Json.parse query).bind goalFor | return "invalid"
  let attempts := if all then ["self", "positive", "original", "successor", "split"] else ["hit"]
  for strategy in attempts do
    if strategy == "split" && count > 8 then continue
    let some proof := propose goal strategy | continue
    let thm := Declaration.thmDecl { name := `SizhiVerified, levelParams := [], type := goal, value := proof }
    match base.addDeclCore 0 0 thm (cancelTk? := none) with
    | .error _ => continue
    | .ok env =>
      if let some (.thmInfo checked) := env.find? `SizhiVerified then
        if checked.type == goal && checked.value == proof then return strategy
  return "unsolved"

end SizhiKernel

public def main (args : List String) : IO Unit := do
  let [data, queries] := args | throw (.userError "expected environment + queries")
  let base ← SizhiKernel.loadBase (← IO.FS.readFile data)
  for q in (← IO.FS.readFile queries).splitOn "\n" do
    if !q.isEmpty then IO.println (← SizhiKernel.check base q)
