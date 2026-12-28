/** Shares the blocks where the disk can, and copies as usual where it cannot. */
export const linuxCopy = ["/bin/cp", "-a", "--reflink=auto"] as const
