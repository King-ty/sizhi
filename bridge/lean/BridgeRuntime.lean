import BJson
import CnLaw.Kernel.Organization

namespace RuleSandbox.Bridge

open RuleSandbox.BJson

def parseTri (j : Val) : Except String CnLaw.Organization.FactStatus :=
  match j with
  | .str s =>
    if s == "established" then .ok .established
    else if s == "negated" then .ok .negated
    else if s == "undetermined" then .ok .undetermined
    else .error ("非法 FactStatus 字符串: " ++ s)
  | _ => .error "FactStatus 参数必须是字符串"

def serTri (t : CnLaw.Organization.FactStatus) : Val :=
  match t with
  | .established => Val.str "established"
  | .negated => Val.str "negated"
  | .undetermined => Val.str "undetermined"

def parseNat (j : Val) : Except String Nat :=
  match j with
  | .num n => if n >= 0 then .ok n.toNat else .error ("Nat 不能为负数: " ++ toString n)
  | _ => .error "Nat 参数必须是整数 JSON 数字"

def serNat (n : Nat) : Val := Val.num (Int.ofNat n)

def parseInt (j : Val) : Except String Int :=
  match j with
  | .num n => .ok n
  | _ => .error "Int 参数必须是整数 JSON 数字"

def serInt (n : Int) : Val := Val.num n

def parseBool (j : Val) : Except String Bool :=
  match j with
  | .bool b => .ok b
  | _ => .error "Bool 参数必须是 true/false"

def serBool (b : Bool) : Val := Val.bool b

def parseOptNat (j : Val) : Except String (Option Nat) :=
  match j with
  | .null => .ok none
  | .num n => if n >= 0 then .ok (some n.toNat) else .error "Option Nat 不能为负数"
  | _ => .error "Option Nat 参数必须是 null 或整数"

def serOptNat (o : Option Nat) : Val :=
  match o with
  | none => Val.null
  | some n => Val.num (Int.ofNat n)

def objField (j : Val) (key : String) : Except String Val :=
  RuleSandbox.BJson.getField j key

def responseJson (r : Except String Val) : String :=
  match r with
  | .ok v => RuleSandbox.BJson.toStr (Val.obj [("ok", Val.bool true), ("result", v)])
  | .error e => RuleSandbox.BJson.toStr (Val.obj [("ok", Val.bool false), ("error", Val.str e)])

end RuleSandbox.Bridge
