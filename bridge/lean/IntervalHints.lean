import Lean
import CnLaw.Kernel.LegalModel

/- The build imports the necessary upstream modules and supplies only catalog
   identifiers. Numerals are candidate cuts, never a proof of a partition. -/
open Lean Meta
namespace SizhiIntervalHints

def hints (name : Name) : MetaM Unit := do
  let mut queue := #[name]
  let mut seen := #[]
  let values ← IO.mkRef (#[0] : Array Nat)
  for _ in [:16] do
    if queue.isEmpty then break
    let n := queue.back!
    queue := queue.pop
    if seen.contains n then continue
    seen := seen.push n
    let f ← whnfD (← mkAppM ``CnLaw.LegalModel.expected #[mkConst n])
    f.forEach fun e => do
      if e.isAppOfArity ``HMul.hMul 6 || e.isAppOfArity ``HAdd.hAdd 6 then
        let some a ← getNatValue? (e.getArg! 4) | return
        let some b ← getNatValue? (e.getArg! 5) | return
        let v := if e.isAppOf ``HMul.hMul then a * b else a + b
        values.modify fun vs => if v < 9007199254740991 && !vs.contains v then vs.push v else vs
      if let .lit (.natVal v) := e then
        values.modify fun a => if v < 9007199254740991 && !a.contains v then a.push v else a
    for k in f.getUsedConstants do
      if (← getConstInfo k).type.isAppOf ``CnLaw.LegalModel then
        unless seen.contains k do queue := queue.push k
  IO.println <| Json.compress <| Json.mkObj [
    ("model", toJson name.toString), ("values", toJson (← values.get)),
    ("unfold", toJson (seen.map Name.toString))]

end SizhiIntervalHints
