import CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits

/-!
# 司直草案对撞的两个独立 Lean 证明

环境为 Lean 4.36.0 和项目锁定的 lean-cn-law c1f95ab1。
在已编译上游模块的 sizhi 根目录下执行
    LEAN_PATH=third_party/lean-cn-law/.lake/build/lib/lean lean tests/lean/Collision.lean

本文件手动表达两份虚构草案。模型侧直接使用上游定义及已证定理。
证明范围是这些形式化表达式。它没有验证网页编辑器到 Lean 的自动翻译，
也没有对自然语言条文、事实或法律适用作出判断。
-/

open CnLaw.Organization
open CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits

namespace SizhiCollisionProof

/-- 与工作台的双向冲突口径一致。一个成立且另一个否定才算冲突。 -/
def opposed (x y : FactStatus) : Prop :=
  (x = .established ∧ y = .negated) ∨ (x = .negated ∧ y = .established)

/-- 虚构草案遗漏第二项条件，只看第一项。 -/
def draftOne (a _b : FactStatus) : FactStatus := a

/-- 对全部三值输入，完整刻画冲突发生的充要条件。 -/
theorem missingCondition (a b : FactStatus) :
    opposed (draftOne a b) (art41NationalEffect.expected a b) ↔
    a = .established ∧ b = .negated := by
  rw [opposed, draftOne, art41_negated_iff, art41_iff]
  constructor
  · intro h
    rcases h with ⟨ha, hab⟩ | ⟨ha, hap, _⟩
    · subst a
      exact ⟨rfl, hab.resolve_left (by decide)⟩
    · exact False.elim (FactStatus.noConfusion (ha.symm.trans hap))
  · rintro ⟨ha, hb⟩
    exact Or.inl ⟨ha, Or.inr hb⟩

/-- 把第二项条件补回来，连未知状态也与上游输出相同。 -/
theorem restoredCondition (a b : FactStatus) :
    a.and b = art41NationalEffect.expected a b := by
  rfl

/-- 期限草案把“超过 k 天”判定为超期。n 和 k 均是无上界自然数。 -/
def draftOverdue (k n : Nat) : FactStatus :=
  FactStatus.ofBool (decide (k < n))

/-- 限定为已知计期天数、延期条件明确为否。对任意草案阈值和任意天数成立。 -/
theorem thresholdConflict (k n : Nat) :
    opposed (draftOverdue k n) (art42GeneralTimeLimit.expected (some n) .negated) ↔
    (k < n ∧ n ≤ 20) ∨ (20 < n ∧ n ≤ k) := by
  rw [opposed, draftOverdue, art42_general_spec_negated]
  simp only [FactStatus.ofBool_eq_established_iff, FactStatus.ofBool_eq_negated_iff,
    decide_eq_true_eq, decide_eq_false_iff_not]
  omega

/-- 22 天的虚构草案与对应的上游分支恰好在 21 天和 22 天冲突。 -/
theorem exactly21or22 (n : Nat) :
    opposed (draftOverdue 22 n) (art42GeneralTimeLimit.expected (some n) .negated) ↔
    n = 21 ∨ n = 22 := by
  rw [thresholdConflict]
  omega

/-- 任意自然数阈值只要不同于模型的 20，就能构造一个反例。 -/
theorem witnessForAnyOtherLimit (k : Nat) (h : k ≠ 20) :
    ∃ n : Nat, opposed (draftOverdue k n) (art42GeneralTimeLimit.expected (some n) .negated) := by
  refine ⟨min k 20 + 1, ?_⟩
  rw [thresholdConflict]
  omega

/-- 相同假设下，将阈值改回 20 后没有相反结论。 -/
theorem noConflictAt20 (n : Nat) :
    ¬ opposed (draftOverdue 20 n) (art42GeneralTimeLimit.expected (some n) .negated) := by
  rw [thresholdConflict]
  omega

/-- 在上述分支上直接判定整族草案的无冲突条件。 -/
theorem allDaysSafeIff (k : Nat) :
    (∀ n : Nat, ¬ opposed (draftOverdue k n)
      (art42GeneralTimeLimit.expected (some n) .negated)) ↔ k = 20 := by
  constructor
  · intro safe
    by_cases h : k = 20
    · exact h
    · obtain ⟨n, hit⟩ := witnessForAnyOtherLimit k h
      exact False.elim (safe n hit)
  · intro h
    subst k
    exact noConflictAt20

#print axioms missingCondition
#print axioms restoredCondition
#print axioms thresholdConflict
#print axioms exactly21or22
#print axioms witnessForAnyOtherLimit
#print axioms noConflictAt20
#print axioms allDaysSafeIff

end SizhiCollisionProof
