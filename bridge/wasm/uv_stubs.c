// Minimal libuv symbols referenced by Lean runtime io.cpp filesystem paths that are not guarded
// under LEAN_EMSCRIPTEN. Pure legal models never invoke filesystem calls; fail loudly if ever hit.

#include <uv.h>
#include <stdlib.h>

const char* uv_strerror(int err) { (void)err; return "io error"; }
int uv_os_tmpdir(char* buffer, size_t* size) { (void)buffer; (void)size; return UV_ENOSYS; }
void uv_fs_req_cleanup(uv_fs_t* req) { (void)req; }

int uv_fs_unlink(uv_loop_t* loop, uv_fs_t* req, const char* path, uv_fs_cb cb) {
  (void)loop; (void)req; (void)path; (void)cb; abort(); return -1;
}
int uv_fs_mkdtemp(uv_loop_t* loop, uv_fs_t* req, const char* tpl, uv_fs_cb cb) {
  (void)loop; (void)req; (void)tpl; (void)cb; abort(); return -1;
}
int uv_fs_mkstemp(uv_loop_t* loop, uv_fs_t* req, const char* tpl, uv_fs_cb cb) {
  (void)loop; (void)req; (void)tpl; (void)cb; abort(); return -1;
}
int uv_fs_stat(uv_loop_t* loop, uv_fs_t* req, const char* path, uv_fs_cb cb) {
  (void)loop; (void)req; (void)path; (void)cb; abort(); return -1;
}
int uv_fs_lstat(uv_loop_t* loop, uv_fs_t* req, const char* path, uv_fs_cb cb) {
  (void)loop; (void)req; (void)path; (void)cb; abort(); return -1;
}
int uv_fs_link(uv_loop_t* loop, uv_fs_t* req, const char* p1, const char* p2, uv_fs_cb cb) {
  (void)loop; (void)req; (void)p1; (void)p2; (void)cb; abort(); return -1;
}
