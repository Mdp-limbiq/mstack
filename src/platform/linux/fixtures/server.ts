// What a server says in its files, as Linux writes it.

const gibibyte = 1024 ** 2

/** `kB` as the kernel does, on the right. */
const row = (name: string, kilobytes: number) => `${`${name}:`.padEnd(16)}${String(kilobytes).padStart(8)} kB\n`

/** Of 16 GiB, with some free for programs. */
export const meminfo = (available: number, total = 16) =>
  row("MemTotal", total * gibibyte) + row("MemFree", 402_120) + row("MemAvailable", available * gibibyte) + row("Buffers", 212_004) +
  row("Cached", 9_120_440) + row("SwapCached", 0) + row("SwapTotal", 0) + "HugePages_Total:       0\n" + row("Hugepagesize", 2048)

export const stalls = (some: string, full: string) =>
  `some avg10=${some} avg60=0.12 avg300=0.05 total=5284610\nfull avg10=${full} avg60=0.00 avg300=0.00 total=3981022\n`

const own = "/user.slice/user-1000.slice/user@1000.service/app.slice/app-mstack.slice/mstack@facturas.service"

/** A server with nothing in the way: no limit, no battery, and Debian. */
export const server: Readonly<Record<string, string>> = {
  "/etc/os-release": "PRETTY_NAME=\"Debian GNU/Linux 13 (trixie)\"\nNAME=\"Debian GNU/Linux\"\nVERSION_ID=\"13\"\nID=debian\nHOME_URL=\"https://www.debian.org/\"\n",
  "/etc/timezone": "America/Santiago\n",
  "/proc/meminfo": meminfo(10),
  "/proc/pressure/memory": stalls("0.00", "0.00"),
  "/proc/loadavg": "0.52 0.58 0.59 2/611 4021\n",
  "/proc/self/cgroup": `0::${own}\n`,
  "/proc/self/mountinfo": [
    "25 30 0:23 / /sys rw,nosuid,nodev,noexec,relatime shared:7 - sysfs sysfs rw",
    "26 30 0:24 / /proc rw,nosuid,nodev,noexec,relatime shared:13 - proc proc rw",
    "30 1 254:1 / / rw,relatime shared:1 - ext4 /dev/vda1 rw,errors=remount-ro",
    "41 30 0:36 / /tmp rw,nosuid,nodev shared:17 - tmpfs tmpfs rw,size=8130344k,nr_inodes=1048576",
    "97 30 0:51 / /srv/team rw,relatime shared:51 - nfs4 10.0.0.2:/team rw,vers=4.2,rsize=1048576,addr=10.0.0.2",
    "99 97 254:16 / /srv/team/this\\040one rw,relatime shared:60 master:3 - xfs /dev/vdb rw,attr2",
    ""
  ].join("\n"),
  "/sys/class/dmi/id/chassis_type": "1\n"
}

export const cgroupOfUnit = `/sys/fs/cgroup${own}`
