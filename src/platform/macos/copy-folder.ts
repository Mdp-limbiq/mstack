/** `-c` makes the copy share its blocks with the first one where the disk can, and copies as usual where it cannot. */
export const macosCopy = ["/bin/cp", "-cRp"] as const
