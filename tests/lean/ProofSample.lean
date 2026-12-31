import Lean

open Lean Elab Tactic Meta

/-- Skip the elaborator's separate reduction pass. The kernel still checks that
    the proposed reflexivity proof has the stated type, including the RHS. -/
elab "check_sample" : tactic => do
  let goal ← getMainGoal
  goal.withContext do
    let some (_, left, _) := (← goal.getType).eq? | throwError "expected equality"
    goal.assign (← mkEqRefl left)
    replaceMainGoal []

/-- String.splitOnAux does not reduce on an arbitrary delimiter until its
    termination equation has been unfolded. The empty-input law is uniform. -/
theorem ProofSample.splitEmpty (separator : String) : "".splitOn separator = [""] := by
  rw [String.splitOn]
  split
  · rfl
  · rw [String.splitOnAux, ite_eq_left (by decide)]
    rfl
