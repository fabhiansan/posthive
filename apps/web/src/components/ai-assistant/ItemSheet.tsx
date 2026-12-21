"use client";

import { useState } from "react";
import Link from "next/link";
import { LoaderCircleIcon } from "lucide-react";
import { ContentTypeSelects } from "@/components/ContentTypeSelects";
import { InlineAlert } from "@/components/InlineAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import {
  dayKey, FORMAT_LABEL, formatPlanDate, LIFECYCLE_LABEL, patchItem, planQuarterErrorMessage, platformLabel,
  type ContextTemplate, type ItemFormat, type ItemPatch, type PlanContext, type PlanDetail, type PlanItem,
} from "@/lib/planQuarter";

interface Props {
  item: PlanItem | null;
  plan: PlanDetail;
  context: PlanContext;
  canManage: boolean;
  onClose: () => void;
  onPlan: (plan: PlanDetail) => void;
}

/** The detail panel of one plan item: every field, editable while Marketing may change it and no draft was made from it. */
export function ItemSheet({ item, ...rest }: Props) {
  return (
    <Sheet open={item !== null} onOpenChange={(o) => !o && rest.onClose()}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-lg">
        {item && <ItemForm key={`${item.id}:${item.updatedAt}`} item={item} {...rest} />}
      </SheetContent>
    </Sheet>
  );
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");

/** The server's rule (templateFits): a template is for one category, one format and a list of platforms. */
const fits = (t: ContextTemplate, platform: string, format: string, category: string) => t.category === category && t.format === format && t.platforms.includes(platform);

/** Templates the person may still pick for this platform, format and category (the one already chosen is kept in the list). */
function compatibleTemplates(context: PlanContext, platform: string, format: string, category: string, keep: string | null): ContextTemplate[] {
  return context.templates.filter((t) => t.id === keep || fits(t, platform, format, category));
}

function ItemForm({ item, plan, context, canManage, onClose, onPlan }: Props & { item: PlanItem }) {
  const locked = item.lifecycleStatus === "draft_created";
  const editable = canManage && !locked;
  const settings = plan.confirmedSettings ?? plan.draftSettings;
  const [form, setForm] = useState({
    plannedDate: dayKey(item.plannedDate),
    platform: item.platform,
    accountIds: item.accountIds,
    pillar: item.pillar,
    category: item.category,
    title: item.title,
    format: item.format,
    keyMessage: item.keyMessage,
    suggestedTemplateId: item.suggestedTemplateId ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const platforms = settings.platforms.includes(item.platform) ? settings.platforms : [item.platform, ...settings.platforms];
  const platformInfo = context.platforms.find((p) => p.platform === form.platform);
  const allowed = settings.accountsByPlatform[form.platform];
  const accounts = (platformInfo?.accounts ?? []).filter((a) => !allowed || allowed.includes(a.id) || item.accountIds.includes(a.id));
  // The server clears a template that stops fitting after an edit of the platform, format or category: show it that way
  const typeChanged = form.platform !== item.platform || form.format !== item.format || form.category !== item.category;
  const templates = compatibleTemplates(context, form.platform, form.format, form.category, typeChanged ? null : item.suggestedTemplateId);
  const template = typeChanged && !templates.some((t) => t.id === form.suggestedTemplateId) ? "" : form.suggestedTemplateId;
  const manual = (field: string) => item.manualFields.includes(field) && <Badge variant="plain" className="ml-2 align-middle">Edited manually</Badge>;

  const patch: ItemPatch = {};
  if (form.plannedDate !== dayKey(item.plannedDate)) patch.plannedDate = form.plannedDate;
  if (form.platform !== item.platform) patch.platform = form.platform;
  if (!sameList(form.accountIds, item.accountIds)) patch.accountIds = form.accountIds;
  if (form.pillar !== item.pillar) patch.pillar = form.pillar;
  if (form.category !== item.category) patch.category = form.category;
  if (form.title.trim() !== item.title) patch.title = form.title.trim();
  if (form.format !== item.format) patch.format = form.format;
  if (form.keyMessage.trim() !== item.keyMessage) patch.keyMessage = form.keyMessage.trim();
  if ((template || null) !== item.suggestedTemplateId) patch.suggestedTemplateId = template || null;

  const problem = !form.title.trim() ? "Add a title."
    : !form.plannedDate ? "Choose a planned date."
    : !form.category ? "Choose a category."
    : !form.pillar ? "Ask Me Anything has no pillar, so it can't be planned. Choose another category."
    : !form.keyMessage.trim() ? "Add a key message."
    : form.accountIds.length === 0 ? "Choose at least one account."
    : null;
  const canSave = editable && !saving && Object.keys(patch).length > 0 && !problem;

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));

  function changePlatform(platform: string) {
    const info = context.platforms.find((p) => p.platform === platform);
    const picked = settings.accountsByPlatform[platform] ?? info?.accounts.map((a) => a.id) ?? [];
    setForm((f) => ({ ...f, platform, accountIds: picked }));
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      onPlan(await patchItem(plan.id, item.id, patch));
      onClose();
    } catch (e) {
      setError(planQuarterErrorMessage(e, "Couldn't save the item. Try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <SheetHeader className="border-b border-border pr-12">
        <SheetTitle>{item.title}</SheetTitle>
        <SheetDescription>
          {platformLabel(context, item.platform)} · {formatPlanDate(item.plannedDate)} · {LIFECYCLE_LABEL[item.lifecycleStatus]}
        </SheetDescription>
      </SheetHeader>

      <form
        aria-label="Plan item details"
        className="flex flex-1 flex-col gap-4 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSave) void save();
        }}
      >
        {!canManage && <InlineAlert tone="info" role="status">View only — Plan the Quarter with AI is managed by Marketing in Team Mode.</InlineAlert>}
        {locked && (
          <InlineAlert tone="info" role="status">
            Draft already created. Edit it in the Content list; later plan edits do not sync to drafts.
            <Link href={item.draftPostJobId ? `/jobs/${item.draftPostJobId}/edit` : "/jobs"} className="mt-1 block type-body-sb-s text-brand-800 underline">
              {item.draftPostJobId ? "Open draft" : "Open Content list"}
            </Link>
          </InlineAlert>
        )}
        {item.lifecycleStatus === "draft_creation_failed" && (
          <InlineAlert tone="danger">The last draft attempt failed: {item.draftError?.message ?? "the draft couldn't be created."} You can edit this item and use Create drafts to try again.</InlineAlert>
        )}

        <label className="block">
          <span className="type-body-sb-xs text-muted">Title / topic{manual("title")}</span>
          <Input className="mt-1.5" value={form.title} disabled={!editable} onChange={(e) => set("title", e.target.value)} />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="type-body-sb-xs text-muted">Planned date (WIB){manual("plannedDate")}</span>
            <input type="date" className="field mt-1.5" value={form.plannedDate} disabled={!editable} onChange={(e) => set("plannedDate", e.target.value)} />
          </label>
          <label className="block">
            <span className="type-body-sb-xs text-muted">Platform{manual("platform")}</span>
            <NativeSelect containerClassName="mt-1.5" value={form.platform} disabled={!editable} onChange={(e) => changePlatform(e.target.value)}>
              {platforms.map((p) => <option key={p} value={p}>{platformLabel(context, p)}</option>)}
            </NativeSelect>
          </label>
        </div>

        <fieldset disabled={!editable}>
          <legend className="type-body-sb-xs text-muted">Accounts{manual("accountIds")}</legend>
          <div className="mt-1.5 flex flex-col gap-1.5">
            {accounts.length === 0 && <p className="type-body-r-xs text-muted">No account is available for this platform.</p>}
            {accounts.map((a) => (
              <label key={a.id} className="flex items-center gap-2 type-body-r-s text-fg">
                <Checkbox
                  checked={form.accountIds.includes(a.id)}
                  onCheckedChange={(on) => set("accountIds", on === true ? [...form.accountIds, a.id] : form.accountIds.filter((id) => id !== a.id))}
                />
                {a.displayName}
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <ContentTypeSelects
            idPrefix="pq-item"
            pillar={form.pillar}
            category={form.category}
            disabled={!editable}
            onChange={(next) => setForm((f) => ({ ...f, pillar: next.pillar ?? "", category: next.category ?? "" }))}
          />
          {(manual("pillar") || manual("category")) && (
            <p className="mt-1 type-body-r-xs text-muted">{["pillar", "category"].filter((f) => item.manualFields.includes(f)).join(" and ")} edited manually</p>
          )}
        </div>

        <label className="block">
          <span className="type-body-sb-xs text-muted">Format{manual("format")}</span>
          <NativeSelect containerClassName="mt-1.5" value={form.format} disabled={!editable} onChange={(e) => set("format", e.target.value as ItemFormat)}>
            {(Object.keys(FORMAT_LABEL) as ItemFormat[]).map((f) => <option key={f} value={f}>{FORMAT_LABEL[f]}</option>)}
          </NativeSelect>
        </label>

        <label className="block">
          <span className="type-body-sb-xs text-muted">Key message{manual("keyMessage")}</span>
          <Textarea className="mt-1.5" rows={4} value={form.keyMessage} disabled={!editable} onChange={(e) => set("keyMessage", e.target.value)} />
        </label>

        <label className="block">
          <span className="type-body-sb-xs text-muted">Suggested template{manual("suggestedTemplateId")}</span>
          <NativeSelect containerClassName="mt-1.5" value={template} disabled={!editable} onChange={(e) => set("suggestedTemplateId", e.target.value)}>
            <option value="">No template</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            {!typeChanged && item.suggestedTemplate && !templates.some((t) => t.id === item.suggestedTemplate!.id) && (
              <option value={item.suggestedTemplate.id}>{item.suggestedTemplate.name}</option>
            )}
          </NativeSelect>
          <span className="mt-1 block type-body-r-xs text-muted">Only templates you can use for this platform, format and category are listed.</span>
        </label>

        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        {editable && problem && Object.keys(patch).length > 0 && <p className="type-body-r-xs text-muted">{problem}</p>}

        <SheetFooter className="mt-auto flex-row justify-end p-0 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>{editable ? "Cancel" : "Close"}</Button>
          {editable && (
            <Button type="submit" disabled={!canSave}>
              {saving && <LoaderCircleIcon className="animate-spin" aria-hidden />}
              {saving ? "Saving…" : "Save changes"}
            </Button>
          )}
        </SheetFooter>
      </form>
    </>
  );
}
