// Lean 4.36 generates zero-argument externs for these two IO actions. The
// matching runtime still declares an unused world token. Keep the originals
// in this translation unit and export exactly the ABI requested by Init.
#define lean_io_create_tempdir sizhi_runtime_create_tempdir
#define lean_io_create_tempfile sizhi_runtime_create_tempfile
#include "runtime/io.cpp"
#undef lean_io_create_tempdir
#undef lean_io_create_tempfile

namespace lean {
extern "C" LEAN_EXPORT obj_res lean_io_create_tempdir() {
    return sizhi_runtime_create_tempdir(lean_box(0));
}
extern "C" LEAN_EXPORT obj_res lean_io_create_tempfile() {
    return sizhi_runtime_create_tempfile(lean_box(0));
}
}
