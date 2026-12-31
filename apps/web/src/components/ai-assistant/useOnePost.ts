"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { pillarFor, type Category } from "@/lib/contentTypes";
import type { PostCopywriting } from "@/lib/copywriting";
import {
  chooseTemplate, compatibleOnePostTemplates, createOnePostDraft, getOnePostContext, onePostDraftProblem, onePostErrorMessage, platformsForAccounts, proposalInputOf, sendOnePostChat,
  type OnePostAccount, type OnePostContext, type OnePostField, type OnePostFormat, type OnePostProposal,
} from "@/lib/onePost";

export interface OnePostMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

// Default chat replies are in Bahasa Indonesia, so the opening line is too; every label and button stays English.
const GREETING_TEXT = "Apa yang ingin kamu posting? Ceritakan idenya dan hal apa pun yang perlu saya perhatikan.";
const greeting = (): OnePostMessage => ({
  id: "hello",
  role: "assistant",
  content: GREETING_TEXT,
  createdAt: new Date().toISOString(),
});

/**
 * The state of One post from scratch: the workspace context, the local conversation, the uncreated proposal and what the
 * person edited by hand. Nothing is stored on the server before Create draft.
 */
export function useOnePost() {
  const [context, setContext] = useState<OnePostContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [messages, setMessages] = useState<OnePostMessage[]>(() => [greeting()]);
  const [proposal, setProposal] = useState<OnePostProposal | null>(null);
  const [accountIds, setAccountIdsState] = useState<string[]>([]);
  const [manualFields, setManualFields] = useState<OnePostField[]>([]);
  const [preservedFields, setPreservedFields] = useState<OnePostField[]>([]);
  const [sending, setSending] = useState(false);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<{ id: string; editUrl: string } | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const seq = useRef(0);
  const creatingRef = useRef(false);

  const nextId = () => `m${++seq.current}`;

  const load = useCallback(() => {
    let live = true;
    setLoading(true);
    setLoadError(null);
    getOnePostContext()
      .then((ctx) => {
        if (live) setContext(ctx);
      })
      .catch((e) => {
        if (live) setLoadError(onePostErrorMessage(e, "Couldn't load One post from scratch. Try again."));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => load(), [load]);

  const retryLoad = useCallback(() => {
    load();
  }, [load]);

  const send = useCallback(
    async (text: string): Promise<void> => {
      const message = text.trim();
      if (!message || creatingRef.current || draft) return;
      const outgoing = {
        messages: [...messages.map((m) => ({ role: m.role, content: m.content })), { role: "user" as const, content: message }],
        proposal: proposal ? proposalInputOf(proposal) : null,
        manualFields,
        accountIds,
      };
      setSending(true);
      try {
        const res = await sendOnePostChat(outgoing);
        const at = new Date().toISOString();
        setMessages((cur) => [
          ...cur,
          { id: nextId(), role: "user", content: message, createdAt: at },
          { id: nextId(), role: "assistant", content: res.reply, createdAt: at },
        ]);
        if (res.status === "proposed" && res.proposal) {
          setProposal(res.proposal);
          setPreservedFields(res.preserved ?? []);
        } else {
          setPreservedFields([]);
        }
      } finally {
        setSending(false);
      }
    },
    [messages, proposal, manualFields, accountIds, draft],
  );

  const platformsNow = useCallback(
    (accounts: OnePostAccount[], ids: readonly string[]) => platformsForAccounts(accounts, ids),
    [],
  );

  const editField = useCallback(
    (field: OnePostField, value: string | string[] | OnePostFormat | PostCopywriting | null) => {
      if (!proposal || draft) return;
      setDraftError(null);
      setPreservedFields([]);
      const nextManual = manualFields.includes(field) ? manualFields : [...manualFields, field];
      const base: OnePostProposal = { ...proposal };
      switch (field) {
        case "title":
          base.title = String(value);
          break;
        case "caption":
          base.caption = String(value);
          break;
        case "keyPoints":
          base.keyPoints = value as string[];
          break;
        case "photoSuggestions":
          base.photoSuggestions = value as string[];
          break;
        case "copywriting":
          base.copywriting = value as PostCopywriting;
          break;
        case "category": {
          const category = value as Category;
          base.category = category;
          base.pillar = pillarFor(category);
          break;
        }
        case "format":
          base.format = value as OnePostFormat;
          break;
        case "suggestedTemplateId":
          base.suggestedTemplateId = value as string | null;
          break;
      }
      const platforms = context ? platformsNow(context.accounts, accountIds) : [];
      const manualTemplate = nextManual.includes("suggestedTemplateId");
      const preferred = field === "suggestedTemplateId" ? (value as string | null) : base.suggestedTemplateId;
      const chosen = chooseTemplate(context?.templates ?? [], platforms, base.category, base.format, preferred, manualTemplate);
      base.suggestedTemplateId = chosen.suggestedTemplateId;
      base.suggestedTemplate = chosen.suggestedTemplate;
      setManualFields(nextManual);
      setProposal(base);
    },
    [proposal, draft, manualFields, context, accountIds, platformsNow],
  );

  const setAccounts = useCallback(
    (ids: string[]) => {
      if (draft) return;
      setDraftError(null);
      setPreservedFields([]);
      setAccountIdsState(ids);
      setProposal((prev) => {
        if (!prev || !context) return prev;
        const platforms = platformsForAccounts(context.accounts, ids);
        const chosen = chooseTemplate(
          context.templates,
          platforms,
          prev.category,
          prev.format,
          prev.suggestedTemplateId,
          manualFields.includes("suggestedTemplateId"),
        );
        return { ...prev, suggestedTemplateId: chosen.suggestedTemplateId, suggestedTemplate: chosen.suggestedTemplate };
      });
    },
    [draft, context, manualFields],
  );

  const createDraft = useCallback(async (): Promise<void> => {
    if (creatingRef.current || draft) return;
    if (!proposal) return;
    const problem = onePostDraftProblem(proposal, accountIds);
    if (problem) {
      setDraftError(problem);
      return;
    }
    creatingRef.current = true;
    setCreating(true);
    setDraftError(null);
    try {
      // Send the template the select shows: a proposal id the context hides (stale, incompatible) becomes none.
      const shown = compatibleOnePostTemplates(context?.templates ?? [], platformsForAccounts(context?.accounts ?? [], accountIds), proposal.category, proposal.format);
      const suggestedTemplateId = shown.some((t) => t.id === proposal.suggestedTemplateId) ? proposal.suggestedTemplateId : null;
      const res = await createOnePostDraft({ ...proposalInputOf(proposal), suggestedTemplateId, accountIds });
      setDraft(res.draft);
    } catch (e) {
      setDraftError(onePostErrorMessage(e, "Couldn't create the draft. Try again."));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }, [draft, proposal, accountIds, context]);

  return {
    context, loading, loadError, retryLoad,
    messages, sending, send,
    proposal, accountIds, manualFields, preservedFields,
    editField, setAccounts,
    draft, creating, draftError, createDraft,
  };
}
