// Shared bounded archive size for the host package builder and export service.
// The expanded owner reading collection alone is about 96 MiB.
export const MAX_PARTICIPANT_PACKAGE_BYTES = 256 * 1024 * 1024;
