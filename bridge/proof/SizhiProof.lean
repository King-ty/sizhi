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
