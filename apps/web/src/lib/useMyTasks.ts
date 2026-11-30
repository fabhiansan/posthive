"use client";

import { fetchMyTasks, type MyTaskList, type MyTaskTab } from "./my-tasks";
import { useAsync, type AsyncState } from "./useDesignTasks";

/** One page of one tab of Marketing's My Task. */
export const useMyTaskList = (tab: MyTaskTab, page: number): AsyncState<MyTaskList> => useAsync(`${tab}:${page}`, () => fetchMyTasks(tab, page));
