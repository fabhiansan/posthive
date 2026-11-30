"use client";

import { fetchReviewTasks, type ReviewList, type ReviewTab } from "./review-tasks";
import { useAsync, type AsyncState } from "./useDesignTasks";

/** One page of one tab of the approver's My Task. */
export const useReviewList = (tab: ReviewTab, page: number): AsyncState<ReviewList> => useAsync(`${tab}:${page}`, () => fetchReviewTasks(tab, page));
