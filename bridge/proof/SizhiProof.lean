import BridgeRuntime
import CnLaw.Kernel.LegalModel.Attributes

/-! Trusted vocabulary for the generated declarations. No case files or user code are imported. -/
open CnLaw.Organization
namespace SizhiProof

def yes : FactStatus := .established
def no : FactStatus := .negated
def unknown : FactStatus := .undetermined
def both (a b : FactStatus) := a.and b
def either (a b : FactStatus) := a.or b
def invert (a : FactStatus) := a.not
def implies (a b : FactStatus) := a.not.or b

def choose : FactStatus → FactStatus → FactStatus → FactStatus
  | .established, a, _ => a
  | .negated, _, b => b
  | .undetermined, a, b => if a = b then a else .undetermined

def branches (w u y n e : FactStatus) := choose u e (choose w y n)

def legacy (w u y : FactStatus) : FactStatus :=
  match w.and u.not with
  | .established => y
  | .negated => .negated
  | .undetermined => .undetermined

def boolYes := true
def boolNo := false
def boolean := FactStatus.ofBool
def known (n : Nat) : Option Nat := some n
def missing : Option Nat := none
def signed (n : Nat) : Int := Int.ofNat n
-- The host only inserts an integer multiplier derived from the declared
-- units. A non-integral ratio is not total on Nat or Int.
def scaleNat (n factor : Nat) : Nat := n * factor
def scaleInt (n : Int) (factor : Nat) : Int := n * Int.ofNat factor
def negative (n : Nat) : Int := -Int.ofNat n
def below (n k : Nat) := FactStatus.ofBool (decide (n < k))
def above (n k : Nat) := FactStatus.ofBool (decide (k < n))
def atMost (n k : Nat) := FactStatus.ofBool (decide (n ≤ k))
def atLeast (n k : Nat) := FactStatus.ofBool (decide (k ≤ n))
def equal (n k : Nat) := FactStatus.ofBool (decide (n = k))

/-- The four modes are both opposite directions, only yes/no, only no/yes, and strict equality. -/
def conflict (mode : Nat) (a b : FactStatus) : Bool :=
  match a, b with
  | .established, .negated => mode != 2
  | .negated, .established => mode != 1
  | .undetermined, .established | .undetermined, .negated
  | .established, .undetermined | .negated, .undetermined => mode == 3
  | _, _ => false

def Agrees (mode : Nat) (draft target : FactStatus) : Prop := conflict mode draft target = false
def Differs (mode : Nat) (draft target : FactStatus) : Prop := conflict mode draft target = true

theorem checked : false = false := rfl
theorem hit : true = true := rfl

theorem splitStatus (p : FactStatus → Prop)
    (a : p .established) (b : p .negated) (c : p .undetermined) : ∀ x, p x := by
  intro x
  cases x <;> assumption

theorem self (mode : Nat) (x : FactStatus) : Agrees mode x x := by cases x <;> rfl

/-- Preserve the symbolic left operand. Reducing a large offset on a free
variable can exhaust a browser stack before comparison with zero. -/
theorem ltZero (n : Nat) : decide (n < 0) = false :=
  decide_eq_false (Nat.not_lt_zero n)

theorem negativeAgreement (mode : Nat) (x : Bool) (h : x = false) :
    Agrees mode no (boolean x) := by
  rw [h]
  exact self mode no

theorem positive (mode : Nat) (x : FactStatus) :
    Agrees mode (choose x .established .negated) x := by cases x <;> rfl

theorem original (mode : Nat) (x : FactStatus) :
    Agrees mode (legacy x .negated .established) x := by cases x <;> rfl

/-- Normalize the two day-boundary notations in the kernel, without bounding the input domain. -/
theorem successor (mode a b : Nat) :
    Agrees mode (choose (atLeast a (b + 1)) yes no) (above a b) := by
  have h : atLeast a (b+1) = above a b := by
    unfold atLeast above
    simp only [Nat.lt_iff_add_one_le]
  rw [h]
  exact positive _ _

end SizhiProof

namespace SizhiProof
open RuleSandbox.BJson RuleSandbox.Bridge CnLaw.Organization

-- Construct values only through the bridge's closed data type. The bridge
-- owns input validation, defaults, function decoding and output selection.
def vNull : Val := .null
def vBool (b : Bool) : Val := .bool b
def vNat (n : Nat) : Val := .num (.ofNat n)
def vInt (n : Int) : Val := .num n
def vString (s : String) : Val := .str s
def itemNil : List Val := []
def itemCons (v : Val) (tail : List Val) := v :: tail
-- Every Fin and every declared choice has a preimage. Do not restrict an
-- unbounded input to the observed value or to a collection of samples.
def vFin (i bound : Nat) : Val := vNat (i % bound)
def vChoice (i : Nat) (first : Val) (rest : List Val) : Val :=
  (first :: rest)[i]?.getD first
def vArray (items : List Val) : Val := .arr items.toArray
def pairNil : List (String × Val) := []
def pairCons (key : String) (v : Val) (tail : List (String × Val)) := (key, v) :: tail
def vObject (fields : List (String × Val)) : Val := .obj fields

def runBridge (run : ModelRunner) (items : List Val) : Except String Val := run items.toArray
def fixed (v : Val) : Except String Val := .ok v
def resultNil : Except String (List (String × Val)) := .ok []
def resultCons (key : String) (v : Except String Val)
    (tail : Except String (List (String × Val))) : Except String (List (String × Val)) := do
  let value ← v
  let rest ← tail
  pure ((key, value) :: rest)

-- Never turn a decoding error into a three-valued result. The theorem
-- requires a successful evaluation of every varying claim and of the formula.
def bundle (logic : Val) (results : Except String (List (String × Val))) : Except String Val := do
  let fields ← results
  evalLogic logic (.obj fields)
def Verified (expected : FactStatus) (actual : Except String Val) : Prop := actual = .ok (serTri expected)
theorem checkedBundle (t : FactStatus) : Verified t (.ok (serTri t)) := rfl
end SizhiProof
