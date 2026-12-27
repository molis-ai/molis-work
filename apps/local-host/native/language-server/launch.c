/* F4, C-03/C-04/C-06. Runs inside bubblewrap's read-only private mount, PID and
 * network namespaces, which are what holds the service: it becomes the installed service,
 * and what it starts stays in them. Landlock narrows what a plain exec can start, for the
 * service and for everything it starts, to its own program and the ELF interpreter the
 * kernel opens for it; seccomp takes away sockets and other processes' memory.
 * All constants here are Linux syscall / Landlock / seccomp ABI values from the system headers. */
#define _GNU_SOURCE
#include <elf.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <link.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

#if defined(__x86_64__)
#define HOST_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define HOST_ARCH AUDIT_ARCH_AARCH64
#endif

#ifdef HOST_ARCH
#define RESULT(action) BPF_STMT(BPF_RET | BPF_K, action)
#define ON_SYSCALL(number, action) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, number, 0, 1), RESULT(action)
static int restrict_syscalls(void) {
    struct sock_filter filter[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, HOST_ARCH, 1, 0),
        RESULT(SECCOMP_RET_KILL_PROCESS),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
#ifdef __X32_SYSCALL_BIT
        BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, __X32_SYSCALL_BIT, 0, 1),
        RESULT(SECCOMP_RET_KILL_PROCESS),
#endif
        ON_SYSCALL(__NR_socket, SECCOMP_RET_ERRNO | EPERM),
        ON_SYSCALL(__NR_io_uring_setup, SECCOMP_RET_ERRNO | EPERM),
        ON_SYSCALL(__NR_ptrace, SECCOMP_RET_ERRNO | EPERM),
        ON_SYSCALL(__NR_process_vm_writev, SECCOMP_RET_ERRNO | EPERM),
        ON_SYSCALL(__NR_pidfd_getfd, SECCOMP_RET_ERRNO | EPERM),
        RESULT(SECCOMP_RET_ALLOW),
    };
    struct sock_fprog program = { sizeof(filter) / sizeof(filter[0]), filter };
    return syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, 0, &program);
}

static int allow_execution(int ruleset, int file) {
    struct landlock_path_beneath_attr rule = { .allowed_access = LANDLOCK_ACCESS_FS_EXECUTE, .parent_fd = file };
    return syscall(__NR_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH, &rule, 0);
}

/* The kernel opens the program's ELF interpreter for execution too. A static program names none. */
static int allow_interpreter(int ruleset, int program) {
    ElfW(Ehdr) header;
    if (pread(program, &header, sizeof(header), 0) != sizeof(header) || memcmp(header.e_ident, ELFMAG, SELFMAG)) return -1;
    for (int index = 0; index < header.e_phnum; index++) {
        ElfW(Phdr) segment;
        if (pread(program, &segment, sizeof(segment), header.e_phoff + index * sizeof(segment)) != sizeof(segment)) return -1;
        if (segment.p_type != PT_INTERP) continue;
        char path[PATH_MAX];
        if (segment.p_filesz == 0 || segment.p_filesz > sizeof(path)
            || pread(program, path, segment.p_filesz, segment.p_offset) != (ssize_t)segment.p_filesz
            || path[segment.p_filesz - 1] != '\0') return -1;
        int interpreter = open(path, O_PATH | O_CLOEXEC);
        return interpreter < 0 ? -1 : allow_execution(ruleset, interpreter);
    }
    return 0;
}

static int restrict_execution(const char *path) {
    struct landlock_ruleset_attr handled = { .handled_access_fs = LANDLOCK_ACCESS_FS_EXECUTE };
    int ruleset = syscall(__NR_landlock_create_ruleset, &handled, sizeof(handled), 0);
    int program = open(path, O_RDONLY | O_CLOEXEC);
    if (ruleset < 0 || program < 0 || allow_execution(ruleset, program) || allow_interpreter(ruleset, program)) return -1;
    return syscall(__NR_landlock_restrict_self, ruleset, 0) ? -1 : close(ruleset);
}
#endif

int main(int argc, char **argv) {
#ifdef HOST_ARCH
    if (argc < 2 || prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) || restrict_execution(argv[1]) || restrict_syscalls()) return EXIT_FAILURE;
    execv(argv[1], argv + 1);
#endif
    return EXIT_FAILURE;
}
