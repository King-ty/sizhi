import Lean
import CnLaw.Kernel.Organization

open Lean

namespace RuleSandbox.Bridge

def parseTri (j : Json) : Except String CnLaw.Organization.FactStatus :=
  match j with
  | .str s =>
    if s == "established" then .ok .established
    else if s == "negated" then .ok .negated
    else if s == "undetermined" then .ok .undetermined
    else .error ("非法 FactStatus 字符串: " ++ s)
  | _ => .error "FactStatus 参数必须是字符串"

def serTri (t : CnLaw.Organization.FactStatus) : Json :=
  match t with
  | .established => Json.str "established"
  | .negated => Json.str "negated"
  | .undetermined => Json.str "undetermined"

def parseNat (j : Json) : Except String Nat :=
  match FromJson.fromJson? (α := Nat) j with
  | .ok n => .ok n
  | .error e => .error ("解析 Nat 失败: " ++ e)

def serNat (n : Nat) : Json := toJson n

def parseInt (j : Json) : Except String Int :=
  match FromJson.fromJson? (α := Int) j with
  | .ok n => .ok n
  | .error e => .error ("解析 Int 失败: " ++ e)

def serInt (n : Int) : Json := toJson n

def parseBool (j : Json) : Except String Bool :=
  match FromJson.fromJson? (α := Bool) j with
  | .ok b => .ok b
  | .error e => .error ("解析 Bool 失败: " ++ e)

def serBool (b : Bool) : Json := toJson b

def parseOptNat (j : Json) : Except String (Option Nat) :=
  if j == Json.null then .ok none
  else
    match FromJson.fromJson? (α := Nat) j with
    | .ok n => .ok (some n)
    | .error e => .error ("解析 Option Nat 失败: " ++ e)

def serOptNat (o : Option Nat) : Json :=
  match o with
  | none => Json.null
  | some n => toJson n

def objField (j : Json) (key : String) : Except String Json :=
  match j.getObj? with
  | .ok obj =>
    match obj.get? key with
    | some v => .ok v
    | none => .error ("JSON 缺少字段: " ++ key)
  | .error e => .error ("参数不是对象，无法读取字段 " ++ key ++ ": " ++ e)

def responseJson (r : Except String Json) : String :=
  match r with
  | .ok v => Json.compress (Json.mkObj [("ok", Json.bool true), ("result", v)])
  | .error e => Json.compress (Json.mkObj [("ok", Json.bool false), ("error", Json.str e)])

end RuleSandbox.Bridge
