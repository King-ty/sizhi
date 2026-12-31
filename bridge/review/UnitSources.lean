import Lean

/- Developer-only metadata. The build loads the locked upstream modules before
   this file. The table supplies lookup requests, never trusted module owners,
   Lean code, units or declaration bodies. -/
open Lean

namespace Sizhi.UnitReview

private def owner? (env : Environment) (n : Name) : Option Name := do
  let idx ← env.getModuleIdxFor? n
  env.header.moduleNames[idx.toNat]?

private def label (ci : ConstantInfo) : String :=
  match ci with
  | .defnInfo _ => "definition"
  | .inductInfo _ => "inductive"
  | .ctorInfo _ => "constructor"
  | .thmInfo _ => "theorem"
  | .opaqueInfo _ => "opaque"
  | .recInfo _ => "recursor"
  | .axiomInfo _ => "axiom"
  | .quotInfo _ => "quotient"

private structure Evidence where
  name : String
  owner : String
  kind : String
  typeHash : String
  valueHash : Option String
  refs : Array String
  range : Option (Array Nat)
  deriving ToJson

/-- Resolve short names strictly inside their declared module. Return *all*
    matches so the caller can reject ambiguities instead of choosing one. -/
private def roots (env : Environment) (input : String) :
    IO (Array (String × String) × Array Name) := do
  let mut requests : Std.HashMap String (Std.HashMap String (Array String)) := {}
  for line in input.splitOn "\n" do
    if line.isEmpty then continue
    let [mod, key] := line.splitOn "\t" | throw <| IO.userError "invalid source request"
    let last := (key.splitOn ".").getLast!
    let group := requests.getD mod {}
    requests := requests.insert mod (group.insert last ((group.getD last #[]).push key))
  let mut links := #[]
  let mut todo := #[]
  for mod in env.header.moduleNames, md in env.header.moduleData do
    let some group := requests[mod.toString]? | continue
    for raw in md.constNames do
      let user := (privateToUserName? raw).getD raw
      let .str _ last := user | continue
      let some keys := group[last]? | continue
      if user.isInternal || owner? env raw != some mod then continue
      for key in keys do
        if user.toString == key || user.toString.endsWith ("." ++ key) then
          links := links.push (mod.toString ++ "#" ++ key, raw.toString)
          todo := todo.push raw
  return (links, todo)

set_option maxHeartbeats 0 in
run_cmd do
  let some input ← IO.getEnv "SIZHI_UNIT_REQUEST" | throwError "missing unit review request"
  let some output ← IO.getEnv "SIZHI_UNIT_RESULT" | throwError "missing unit review output"
  let env ← getEnv
  let (links, todo) ← roots env (← IO.FS.readFile input)
  let out ← IO.FS.Handle.mk output .write
  out.putStrLn (toJson links).compress
  let mut queue := todo
  let mut seen : Std.HashSet Name := {}
  while !queue.isEmpty do
    let n := queue.back!
    queue := queue.pop
    if seen.contains n then continue
    seen := seen.insert n
    let some ci := env.find? n | throwError "declaration unavailable: {n}"
    let some mod := owner? env n | throwError "missing declaration owner: {n}"
    -- Walk type, body, constructors and recursive families, without expanding
    -- all of Lean/Std. Explicit references into the toolchain are roots.
    let mut refs := #[]
    for dep in ci.getUsedConstantsAsSet do
      if n == dep then continue
      let some parent := owner? env dep | continue
      if !(`CnLaw).isPrefixOf parent then continue
      refs := refs.push dep.toString
      if !seen.contains dep then queue := queue.push dep
    let pos ← findDeclarationRanges? n
    let range := pos.map fun item =>
      let r := item.range
      #[r.pos.line, r.pos.column, r.endPos.line, r.endPos.column]
    let row : Evidence := {
      name := n.toString, owner := mod.toString, kind := label ci
      typeHash := toString (hash ci.type)
      valueHash := (ci.value? (allowOpaque := true)).map fun v => toString (hash v)
      refs := refs.qsort (· < ·), range
    }
    out.putStrLn (toJson row).compress
  out.flush

end Sizhi.UnitReview
