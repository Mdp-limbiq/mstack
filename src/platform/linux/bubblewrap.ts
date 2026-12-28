import { Effect } from "effect"
import { Processes } from "../../core/services/platform.ts"
import type { SandboxLack as Lack } from "../../core/services/platform.ts"
import type { Reads } from "./reads.ts"

// The sandbox of dsh here is bubblewrap, and it needs that a program with no rights may make a place of its own ("user
// namespaces"). Some systems do not allow it. Then dsh goes on to Landlock, that cannot close a folder to who reads, and
// mstack refuses that one: no role would run a command. mstack changes nothing of the system: it says what to call.

const installs: ReadonlyArray<readonly [string, string]> = [
  ["debian", "sudo apt-get install bubblewrap"],
  ["ubuntu", "sudo apt-get install bubblewrap"],
  ["fedora", "sudo dnf install bubblewrap"],
  ["rhel", "sudo dnf install bubblewrap"],
  ["arch", "sudo pacman -S bubblewrap"],
  ["suse", "sudo zypper install bubblewrap"],
  ["alpine", "sudo apk add bubblewrap"]
]

/** `/etc/os-release`: which one it is, and which ones it comes from. */
export const howToInstall = (osRelease: string | undefined): string => {
  const its = [...(osRelease ?? "").matchAll(/^(?:ID|ID_LIKE)="?([^"\n]*)"?$/gm)].flatMap(([, names]) => names!.split(" "))
  const found = its.flatMap((name) => installs.filter(([one]) => name === one || (one === "suse" && name.startsWith("opensuse"))))[0]
  return found?.[1] ?? "install the package `bubblewrap` of this system"
}

/** With what dsh asks of it: `bwrapProfileArgs` of `@deepseek-ai/dsh-util-bwrap`. */
export const asDsh = ["--ro-bind", "/", "/", "--dev", "/dev", "--unshare-pid", "--proc", "/proc", "--die-with-parent"] as const

const profile = "bwrap-userns-restrict"

/** Why the sandbox does not start here, and with what it does. Undefined when it starts. */
export const bubblewrapLacks = Effect.fnUntraced(function*({ text }: Reads) {
  const { run, which } = yield* Processes
  if ((yield* which("bwrap")) === undefined) {
    return { says: "bubblewrap is not installed", fix: howToInstall(yield* text("/etc/os-release")) } satisfies Lack
  }
  const { exitCode, stderr } = yield* run("bwrap", [...asDsh, "--", "true"], { env: { LC_ALL: "C" }, timeout: "20 seconds" })
  if (exitCode === 0) return undefined

  const said = stderr.trim().split("\n")[0] || `it ended with ${exitCode}`
  const setting = (path: string) => Effect.map(text(path), (value) => value?.trim())
  const permanent = (line: string) => `echo '${line}' | sudo tee /etc/sysctl.d/60-mstack.conf && sudo sysctl --system`
  if ((yield* setting("/proc/sys/user/max_user_namespaces")) === "0") {
    return { says: `the kernel allows no user namespaces: ${said}`, fix: permanent("user.max_user_namespaces = 15000") } satisfies Lack
  }
  if ((yield* setting("/proc/sys/kernel/unprivileged_userns_clone")) === "0") {
    return { says: `the kernel allows user namespaces only to root: ${said}`, fix: permanent("kernel.unprivileged_userns_clone = 1") } satisfies Lack
  }
  // Only for bubblewrap. To turn it off for all the programs would open more than is needed
  if ((yield* setting("/proc/sys/kernel/apparmor_restrict_unprivileged_userns")) === "1") {
    return {
      says: `AppArmor does not let bubblewrap make a user namespace: ${said}`,
      fix: `sudo apt-get install apparmor-profiles && sudo install -m 0644 /usr/share/apparmor/extra-profiles/${profile} /etc/apparmor.d/ && sudo apparmor_parser -r /etc/apparmor.d/${profile}`
    } satisfies Lack
  }
  if (/mount proc/i.test(said)) {
    return { says: `this is a container that does not let it mount /proc: ${said}`, fix: "start the container with --privileged, or use a virtual machine" } satisfies Lack
  }
  return { says: `bubblewrap does not start: ${said}`, fix: `bwrap ${asDsh.join(" ")} -- true` } satisfies Lack
})
