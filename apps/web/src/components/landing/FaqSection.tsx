"use client";

import { useId, useState } from "react";
import { PlusIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { PAID_PLANS, TRIAL_PLAN, YEARLY_DISCOUNT_PERCENT } from "@/lib/pricing-plans";

const accountLimits = new Intl.ListFormat("en-US", { type: "disjunction" }).format(
  PAID_PLANS.map(({ maxAccounts, name }) => `${maxAccounts} on ${name}`),
);
const pro = PAID_PLANS.find(({ id }) => id === "pro")!;

const QUESTIONS = [
  {
    id: "platforms",
    question: "Which social media platforms does Lilt support?",
    answer: "You can schedule Instagram and LinkedIn posts from one calendar. Support for Threads, TikTok and YouTube is planned for the web editor.",
  },
  {
    id: "accounts",
    question: "Can I manage multiple accounts or brands?",
    answer: `Yes. Use a separate workspace for each brand. The account limits per workspace are ${accountLimits}.`,
  },
  {
    id: "collaboration",
    question: "How does team collaboration work?",
    answer: "Invite teammates to your workspace. Marketers can draft posts, designers can prepare templates, and reviewers can approve content before it goes live.",
  },
  {
    id: "trial",
    question: "What’s the difference between the free trial and Pro?",
    answer: `The ${TRIAL_PLAN.days}-day trial includes ${TRIAL_PLAN.maxAccounts} social accounts, ${TRIAL_PLAN.maxSeats} workspace member and ${TRIAL_PLAN.maxPostsPerMonth} posts per month. Pro includes ${pro.maxAccounts} accounts, ${pro.maxSeats} members and ${pro.maxPostsPerMonth === null ? "unlimited posts" : `${pro.maxPostsPerMonth} posts per month`}.`,
  },
  {
    id: "billing",
    question: "How does billing work?",
    answer: `Paid plans are billed monthly per workspace. Prices are shown in USD. You can preview yearly pricing with a ${YEARLY_DISCOUNT_PERCENT}% discount. Yearly checkout is coming soon.`,
  },
  {
    id: "cancellation",
    question: "Can I cancel anytime?",
    answer: "Yes. The workspace owner can cancel in Billing. You keep access until the end of the current billing period.",
  },
  {
    id: "assistant",
    question: "What can the AI Marketing Assistant do?",
    answer: "It can suggest content ideas, draft or refine captions, generate images and turn a quarterly marketing plan into calendar drafts.",
  },
];

export function FaqSection() {
  const instanceId = useId();
  const [openId, setOpenId] = useState<string | null>(QUESTIONS[0].id);

  return (
    <section id="faq" aria-labelledby="faq-title" className="px-5 py-20 sm:px-6 xl:py-32.5">
      <div className="flex flex-col items-center text-center">
        <p className="flex min-h-8 items-center rounded-full border border-neutral-900 px-4 type-body-sb-xs text-neutral-800">
          FAQ
        </p>
        <h2 id="faq-title" className="mt-6 text-balance type-display-m-6 tracking-tight text-neutral-900 sm:[font:500_3.5rem/3.75rem_var(--ff-barlow)]">
          Questions, answered.
        </h2>
        <p className="mt-4 max-w-140 text-pretty type-body-r-m text-neutral-600 sm:type-body-r-l">
          Everything you need to know before you start. Can’t find an answer? Contact our team.
        </p>
      </div>

      <div className="mx-auto mt-9 grid max-w-220 grid-cols-1 gap-3 sm:mt-14">
        {QUESTIONS.map(({ id, question, answer }) => {
          const isOpen = openId === id;
          const panelId = `${instanceId}-${id}`;
          const buttonId = `${panelId}-button`;

          return (
            <div
              key={id}
              className={cn(
                "min-w-0 rounded-[20px] border border-border bg-white motion-safe:transition-[border-color,box-shadow] motion-safe:duration-200",
                isOpen && "border-brand-500 shadow-lg shadow-brand-500/35 ring-1 ring-inset ring-brand-500",
              )}
            >
              <h3>
                <button
                  type="button"
                  id={buttonId}
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => setOpenId(isOpen ? null : id)}
                  className="group flex min-h-18 w-full cursor-pointer items-center justify-between gap-3 rounded-[20px] px-4 py-4 text-left type-body-sb-m text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 sm:min-h-21 sm:px-7 sm:py-6 sm:type-body-sb-l"
                >
                  <span className="min-w-0 wrap-break-word">{question}</span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "grid size-9 shrink-0 place-items-center rounded-full motion-safe:transition-colors motion-safe:duration-200",
                      isOpen ? "bg-brand-500" : "bg-brand-100 group-hover:bg-brand-200",
                    )}
                  >
                    <PlusIcon className={cn("size-4 motion-safe:transition-transform motion-safe:duration-200", isOpen && "rotate-45")} strokeWidth={3} />
                  </span>
                </button>
              </h3>
              <div
                id={panelId}
                role="region"
                aria-labelledby={buttonId}
                aria-hidden={!isOpen}
                className={cn(
                  "grid motion-safe:transition-[grid-template-rows] motion-safe:duration-200 motion-safe:ease-out",
                  isOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
                )}
              >
                <div className="min-h-0 overflow-hidden">
                  <p className="px-4 pb-5 type-body-r-m text-neutral-600 sm:px-7 sm:pb-6">{answer}</p>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mx-auto mt-10 flex w-fit max-w-full flex-wrap items-center justify-center gap-x-4 gap-y-2 rounded-full border border-border bg-white px-4 py-3 text-center text-neutral-900 sm:pr-3 sm:pl-7">
        <span className="type-body-m-s">Still have questions?</span>
        <a
          href="mailto:guna@posthive.co"
          className="inline-flex min-h-11 items-center rounded-xl border border-brand-500 px-4 type-body-m-s text-brand-800 hover:bg-brand-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 sm:min-h-9"
        >
          Contact support
        </a>
      </div>
    </section>
  );
}
