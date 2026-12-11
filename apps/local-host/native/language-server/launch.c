/* F4, C-03/C-04/C-06. Runs inside bubblewrap's read-only private mount, PID and
 * network namespaces. Permit the initial exec of the installed service exactly once.
 * After the listener is closed, the kernel refuses all subsequent exec requests.
 * All constants here are Linux syscall / seccomp ABI values from the system headers. */
#define _GNU_SOURCE
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

#if defined(__x86_64__)
#define HOST_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define HOST_ARCH AUDIT_ARCH_AARCH64
#endif

#ifdef HOST_ARCH
#define RESULT(action) BPF_STMT(BPF_RET | BPF_K, action)
#define ON_SYSCALL(number, action) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, number, 0, 1), RESULT(action)
static int exec_listener(void) {
    struct sock_filter filter[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, HOST_ARCH, 1, 0),
        RESULT(SECCOMP_RET_KILL_PROCESS),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
#ifdef __X32_SYSCALL_BIT
        BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, __X32_SYSCALL_BIT, 0, 1),
        RESULT(SECCOMP_RET_KILL_PROCESS),
#endif
        ON_SYSCALL(__NR_execve, SECCOMP_RET_USER_NOTIF),
        ON_SYSCALL(__NR_execveat, SECCOMP_RET_USER_NOTIF),
        ON_SYSCALL(__NR_socket, SECCOMP_RET_ERRNO | EPERM),
        ON_SYSCALL(__NR_io_uring_setup, SECCOMP_RET_ERRNO | EPERM),
        ON_SYSCALL(__NR_ptrace, SECCOMP_RET_ERRNO | EPERM),
        ON_SYSCALL(__NR_process_vm_writev, SECCOMP_RET_ERRNO | EPERM),
        ON_SYSCALL(__NR_pidfd_getfd, SECCOMP_RET_ERRNO | EPERM),
        RESULT(SECCOMP_RET_ALLOW),
    };
    struct sock_fprog program = { sizeof(filter) / sizeof(filter[0]), filter };
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) == -1) return -1;
    return syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_NEW_LISTENER, &program);
}
#endif

int main(int argc, char **argv) {
#ifdef HOST_ARCH
    if (argc < 2) return EXIT_FAILURE;
    int listener = exec_listener();
    if (listener < 0) return EXIT_FAILURE;
    pid_t server = fork();
    if (server == 0) {
        close(listener);
        execv(argv[1], argv + 1);
        _exit(EXIT_FAILURE);
    }
    if (server < 0) return EXIT_FAILURE;
    struct seccomp_notif request = {0};
    if (ioctl(listener, SECCOMP_IOCTL_NOTIF_RECV, &request) < 0 || request.pid != (unsigned)server)
        return EXIT_FAILURE;
    struct seccomp_notif_resp response = { .id = request.id, .flags = SECCOMP_USER_NOTIF_FLAG_CONTINUE };
    if (ioctl(listener, SECCOMP_IOCTL_NOTIF_SEND, &response) < 0) return EXIT_FAILURE;
    close(listener);
    int status;
    while (waitpid(server, &status, 0) < 0) if (errno != EINTR) return EXIT_FAILURE;
    return WIFEXITED(status) ? WEXITSTATUS(status) : EXIT_FAILURE;
#else
    return EXIT_FAILURE;
#endif
}
