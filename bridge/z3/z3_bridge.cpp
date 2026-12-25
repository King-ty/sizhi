// Thin C ABI wrapper around Z3 C++ API for single-threaded browser WebAssembly builds.
// Each call uses a fresh context and solver so queries never share declarations or models.

#include <z3++.h>

#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <sstream>
#include <string>

namespace {

char* dupString(const std::string& s) {
  char* out = static_cast<char*>(std::malloc(s.size() + 1));
  if (!out) return nullptr;
  std::memcpy(out, s.c_str(), s.size() + 1);
  return out;
}

std::string jsonEscape(const std::string& s) {
  std::string out;
  for (char c : s) {
    const unsigned char uc = static_cast<unsigned char>(c);
    if (c == '"' || c == '\\') {
      out += '\\';
      out += c;
    } else if (uc >= 0x20) {
      out += c;
    }
  }
  return out;
}

std::string unknownJson(const std::string& reason) {
  return "{\"status\":\"unknown\",\"reason\":\"" + jsonEscape(reason) + "\"}";
}

}  // namespace

extern "C" {

char* zs_solve(const char* script, const char* namesCsv, int timeoutMs) {
  try {
    z3::context ctx;
    z3::solver solver(ctx);
    z3::params params(ctx);
    params.set("timeout", static_cast<unsigned>(timeoutMs > 0 ? timeoutMs : 10000));
    solver.set(params);
    solver.from_string(script ? script : "");

    const z3::check_result r = solver.check();
    if (r == z3::unsat) return dupString("{\"status\":\"unsat\"}");
    if (r != z3::sat) return dupString(unknownJson(solver.reason_unknown()));

    z3::model model = solver.get_model();
    std::string out = "{\"status\":\"sat\",\"values\":{";
    std::stringstream ss(namesCsv ? namesCsv : "");
    std::string name;
    bool first = true;
    while (std::getline(ss, name, ',')) {
      if (name.empty()) continue;
      z3::expr val = model.eval(ctx.int_const(name.c_str()), true);
      int64_t iv = 0;
      if (!val.is_numeral_i64(iv)) {
        const std::string text = val.to_string();
        size_t pos = 0;
        iv = std::stoll(text, &pos);
      }
      if (!first) out += ',';
      first = false;
      out += "\"" + jsonEscape(name) + "\":" + std::to_string(iv);
    }
    out += "}}";
    return dupString(out);
  } catch (const z3::exception& e) {
    return dupString(unknownJson(e.msg()));
  } catch (const std::exception& e) {
    return dupString(unknownJson(e.what()));
  }
}

void zs_free(void* p) {
  std::free(p);
}

}
