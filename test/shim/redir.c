#define _GNU_SOURCE
#include <dlfcn.h>
#include <string.h>
#include <stdlib.h>
#include <stdio.h>
#include <unistd.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdarg.h>

static void *(*real_dlopen)(const char *, int);
static int (*real_execve)(const char *, char *const[], char *const[]);
static int (*real_posix_spawn)(pid_t *, const char *, const posix_spawn_file_actions_t *,
  const posix_spawnattr_t *, char *const[], char *const[]);
static int (*real_posix_spawnp)(pid_t *, const char *, const posix_spawn_file_actions_t *,
  const posix_spawnattr_t *, char *const[], char *const[]);

static void dbg(const char *tag, const char *s) {
  int fd = open("/tmp/shim.log", O_WRONLY | O_CREAT | O_APPEND, 0644);
  if (fd >= 0) { dprintf(fd, "%s %s\n", tag, s); close(fd); }
}

void *dlopen(const char *file, int flag) {
  if (!real_dlopen) real_dlopen = dlsym(RTLD_NEXT, "dlopen");
  const char *p = file;
  char buf[4096];
  const char *root = getenv("LOCAL_WESTON_TREE");
  if (p && root && (strstr(p, "/libweston-10/") || strstr(p, "/weston/"))) {
    const char *mark = strstr(p, "/usr/lib/");
    if (mark && snprintf(buf, sizeof(buf), "%s%s", root, mark) < (int)sizeof(buf))
      p = buf;
  }
  return real_dlopen(p, flag);
}

static const char *remap(const char *path, char *buf, size_t n) {
  const char *root = getenv("LOCAL_WESTON_TREE");
  if (path && root && strstr(path, "/weston-")) {
    const char *mark = strstr(path, "/usr/lib/");
    if (mark && snprintf(buf, n, "%s%s", root, mark) < (int)n) return buf;
  }
  return path;
}

int execve(const char *path, char *const argv[], char *const envp[]) {
  if (!real_execve) real_execve = dlsym(RTLD_NEXT, "execve");
  char buf[4096];
  const char *np = remap(path, buf, sizeof(buf));
  dbg("execve:", np);
  return real_execve(np, argv, envp);
}

int posix_spawn(pid_t *pid, const char *path, const posix_spawn_file_actions_t *fa,
  const posix_spawnattr_t *attr, char *const argv[], char *const envp[]) {
  if (!real_posix_spawn) real_posix_spawn = dlsym(RTLD_NEXT, "posix_spawn");
  char buf[4096];
  const char *np = remap(path, buf, sizeof(buf));
  dbg("posix_spawn:", np);
  return real_posix_spawn(pid, np, fa, attr, argv, envp);
}

int posix_spawnp(pid_t *pid, const char *path, const posix_spawn_file_actions_t *fa,
  const posix_spawnattr_t *attr, char *const argv[], char *const envp[]) {
  if (!real_posix_spawnp) real_posix_spawnp = dlsym(RTLD_NEXT, "posix_spawnp");
  char buf[4096];
  const char *np = remap(path, buf, sizeof(buf));
  dbg("posix_spawnp:", np);
  return real_posix_spawnp(pid, np, fa, attr, argv, envp);
}

int execl(const char *path, const char *arg0, ...) {
  va_list ap;
  char *argv[256];
  int i = 1;
  argv[0] = (char *)arg0;
  va_start(ap, arg0);
  do { argv[i] = va_arg(ap, char *); } while (argv[i] && i < 254);
  argv[i < 255 ? i : 255] = NULL;
  va_end(ap);
  char buf[4096];
  const char *np = remap(path, buf, sizeof(buf));
  dbg("execl:", np);
  return execve(np, argv, environ);
}
