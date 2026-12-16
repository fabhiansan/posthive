// A stand-in for the PostActivity table in route tests that replace Prisma: it keeps every row the routes write, so a test can
// say what the history of a request was. Used as `postActivity: fakeActivity.table` in the fake `prisma` of a test file.
export const fakeActivity = {
  rows: [] as Record<string, unknown>[],
  /** How many inserts it took: a bulk action must be one, not one per post. */
  inserts: 0,
  table: {
    createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
      fakeActivity.inserts++;
      fakeActivity.rows.push(...data);
      return { count: data.length };
    },
  },
  reset() {
    fakeActivity.rows = [];
    fakeActivity.inserts = 0;
  },
  /** The actions written for one post, oldest first. */
  actions(postJobId?: string) {
    return fakeActivity.rows.filter((r) => !postJobId || r.postJobId === postJobId).map((r) => r.action as string);
  },
};
