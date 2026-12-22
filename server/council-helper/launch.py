"""Starts the optional council helper shut away from the rest of Homewick.

The helper is a large outside program that runs as the same user as Homewick, so
ordinary file permissions would let it read the household's database. This small
launcher uses Landlock, a Linux feature any program can use to give up access
(no root needed), and then turns into the helper. From then on the helper, and
anything it starts, can only:

  - read and run Python, the helper's own packages and the system's libraries;
  - read the few system settings needed to reach a website by name;
  - read and write its own temporary folder.

It can open nothing else: not the data and backup folders, not Homewick's own
folder, and not /proc, where the server's settings and keys can otherwise be
read. The network is left alone, because reaching council websites is the
helper's job.

What this does not do:

  - stop the helper running code it downloaded. Starting a program straight from
    its folder is refused, but there are ways round that (Python itself is one).
    Whatever it starts is held to the same limits;
  - stop it changing the permissions of files Homewick owns. Landlock has no rule
    for that. It still could not read or edit what is in them;
  - on Landlock 1 and 2 (Linux 5.13 to 6.1), stop it emptying a file it cannot
    open. That is why those versions are reported as "partly", not "isolated".

Usage:
  python -I -S launch.py --work DIR [--hide PATH]... [--require] -- PROGRAM [ARG]...

  --work     the helper's temporary folder
  --hide     never allow this file or folder, even inside an allowed one
  --require  do not start the program at all if it cannot be fully shut away

One line about the outcome is written to file descriptor 3: "isolated ...",
"partly ..." or "open ...". Where Landlock is missing (an old kernel, or a container that blocks
it) the program still starts, so bin days keep working; Homewick logs it.

-I and -S matter: they stop Python running code from the helper's packages
before the restrictions are in place. Only the standard library is used here.
"""
import ctypes
import os
import shutil
import sys

STATUS_FD = 3
EXIT_REFUSED = 77

# The first Landlock version that can stop files being emptied (Linux 6.2).
FULL_VERSION = 3

# The same numbers on every processor type Homewick runs on.
SYS_CREATE_RULESET, SYS_ADD_RULE, SYS_RESTRICT_SELF = 444, 445, 446
PR_SET_NO_NEW_PRIVS = 38

# Access rights, from the kernel's include/uapi/linux/landlock.h.
EXECUTE, WRITE_FILE, READ_FILE, READ_DIR = 1 << 0, 1 << 1, 1 << 2, 1 << 3
REMOVE_DIR, REMOVE_FILE = 1 << 4, 1 << 5
MAKE_DIR, MAKE_REG, MAKE_SOCK, MAKE_FIFO, MAKE_SYM = 1 << 7, 1 << 8, 1 << 9, 1 << 10, 1 << 12
REFER, TRUNCATE = 1 << 13, 1 << 14
FILE_RIGHTS = EXECUTE | WRITE_FILE | READ_FILE | TRUNCATE

READ_AND_RUN = EXECUTE | READ_FILE | READ_DIR
READ = READ_FILE | READ_DIR
READ_WRITE_FILE = READ_FILE | WRITE_FILE | TRUNCATE
OWN_FOLDER = (
    READ | WRITE_FILE | TRUNCATE | REFER | REMOVE_DIR | REMOVE_FILE
    | MAKE_DIR | MAKE_REG | MAKE_SOCK | MAKE_FIFO | MAKE_SYM
)

SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/nix/store"]
# Not all of /etc: some set-ups keep passwords there.
SETTINGS = [
    "/etc/" + name
    for name in (
        "resolv.conf", "hosts", "host.conf", "nsswitch.conf", "gai.conf", "services", "protocols",
        "ssl", "pki", "ca-certificates", "crypto-policies", "localtime", "timezone", "mime.types",
        "ld.so.cache", "passwd", "group",
    )
]
DEVICES = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom"]


class Unavailable(Exception):
    pass


class RulesetAttr(ctypes.Structure):
    _fields_ = [("access_fs", ctypes.c_uint64), ("access_net", ctypes.c_uint64), ("scoped", ctypes.c_uint64)]


class PathBeneathAttr(ctypes.Structure):
    _pack_ = 1
    _fields_ = [("allowed_access", ctypes.c_uint64), ("parent_fd", ctypes.c_int32)]


def libc():
    return ctypes.CDLL(None, use_errno=True)


def syscall(number, *args):
    call = libc().syscall
    call.restype = ctypes.c_long
    result = call(ctypes.c_long(number), *args)
    if result < 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))
    return result


def landlock_version():
    """The kernel's Landlock version, or Unavailable."""
    try:
        return syscall(SYS_CREATE_RULESET, None, ctypes.c_size_t(0), ctypes.c_uint32(1))
    except OSError as err:
        raise Unavailable("no Landlock here: " + err.strerror)


def rights_known_to(version):
    """Every file access right this version of Landlock can control."""
    count = 13 if version < 2 else 14 if version < 3 else 15 if version < 5 else 16
    return (1 << count) - 1


def within(path, folder):
    return path == folder or path.startswith(folder.rstrip("/") + "/")


def split_around(path, hidden):
    """`path`, or, when something hidden is inside it, the parts of it that hold nothing hidden."""
    if not any(within(h, path) for h in hidden):
        return [path]
    parts = []
    try:
        names = sorted(os.listdir(path))
    except OSError:
        return parts
    for name in names:
        child = os.path.join(path, name)
        # A link could point at the very thing being hidden; whatever it points at has its own rule or none.
        if not os.path.islink(child) and child not in hidden:
            parts.extend(split_around(child, hidden))
    return parts


def python_folders(program):
    """Where this Python and the one being started keep their files, virtual environments included."""
    folders = [sys.base_prefix, sys.base_exec_prefix]
    for exe in (sys.executable, shutil.which(program)):
        if not exe:
            continue
        exe = os.path.abspath(exe)
        folders.extend([exe, os.path.realpath(exe)])
        environment = os.path.dirname(os.path.dirname(exe))
        if os.path.isfile(os.path.join(environment, "pyvenv.cfg")):
            folders.append(environment)
    # A Python installed straight into "/" keeps its files in folders already listed in SYSTEM.
    return [f for f in folders if os.path.realpath(f) != "/"]


def isolate(work, hide, program):
    """Give up access to everything but the lists above. Returns the Landlock version used."""
    version = landlock_version()
    known = rights_known_to(version)
    # Version 6 and up can also stop it signalling Homewick, or reaching its abstract sockets.
    attr = RulesetAttr(known, 0, 3 if version >= 6 else 0)
    size = 24 if version >= 6 else 16 if version >= 4 else 8
    hidden = [os.path.realpath(h) for h in hide]

    rules = []
    for root in SYSTEM + python_folders(program):
        rules.extend((part, READ_AND_RUN) for part in split_around(os.path.realpath(root), hidden))
    for root in SETTINGS:
        rules.extend((part, READ) for part in split_around(os.path.realpath(root), hidden))
    rules.extend((device, READ_WRITE_FILE) for device in DEVICES)
    rules.append((os.path.realpath(work), OWN_FOLDER))

    try:
        ruleset = syscall(SYS_CREATE_RULESET, ctypes.byref(attr), ctypes.c_size_t(size), ctypes.c_uint32(0))
        for path, rights in rules:
            try:
                fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
            except OSError:
                continue  # not on this system
            try:
                if not os.path.isdir(path):
                    rights &= FILE_RIGHTS
                rule = PathBeneathAttr(rights & known, fd)
                syscall(SYS_ADD_RULE, ctypes.c_int(ruleset), ctypes.c_int(1), ctypes.byref(rule), ctypes.c_uint32(0))
            finally:
                os.close(fd)
        if libc().prctl(PR_SET_NO_NEW_PRIVS, *[ctypes.c_ulong(n) for n in (1, 0, 0, 0)]) != 0:
            raise OSError(ctypes.get_errno(), "could not give up new privileges")
        syscall(SYS_RESTRICT_SELF, ctypes.c_int(ruleset), ctypes.c_uint32(0))
        os.close(ruleset)
    except OSError as err:
        raise Unavailable("Landlock did not work: " + str(err.strerror))
    return version


def report(line):
    """Tell Homewick, then close every inherited file but input, output and errors."""
    try:
        os.write(STATUS_FD, (line + "\n").encode("utf-8", "replace"))
    except OSError:
        pass
    os.closerange(STATUS_FD, 256)


def main(argv):
    split = argv.index("--")
    options, command = argv[:split], argv[split + 1:]
    work, hide, require = None, [], False
    while options:
        option = options.pop(0)
        if option == "--work":
            work = options.pop(0)
        elif option == "--hide":
            hide.append(options.pop(0))
        elif option == "--require":
            require = True
        else:
            sys.exit("launch.py: unknown option " + option)
    if not work or not command:
        sys.exit("launch.py: --work and a program are needed")

    try:
        version = isolate(work, hide, command[0])
        full = version >= FULL_VERSION
        report(("isolated (Landlock %d)" if full else "partly (Landlock %d: files can still be emptied)") % version)
    except Unavailable as err:
        full = False
        report("open (%s)" % err)
    if require and not full:
        sys.exit(EXIT_REFUSED)
    try:
        os.execvp(command[0], command)
    except OSError as err:
        sys.exit("launch.py: could not start the helper: " + str(err.strerror))


if __name__ == "__main__":
    main(sys.argv[1:])
