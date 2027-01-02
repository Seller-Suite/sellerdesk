import { COUNTRIES, CURRENCIES, type BusinessSettings } from '@repo/contracts';
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  Banner,
  Button,
  Card,
  FormField,
  Text,
  TextInput,
} from '@repo/ui';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';

import type { PrivateReadVisit } from '@/providers/usePrivateReadVisit';

import { BUSINESS_SETTINGS_FIELDS, BUSINESS_SETTINGS_STRINGS as STRINGS } from './constants';
import {
  StaleSaveError,
  useUnsavedChangesGuard,
  useUpdateBusinessSettings,
  type SaveGate,
} from './hooks';
import type {
  BusinessSettingsFieldErrors,
  BusinessSettingsFormValues,
  SettingsEditAccess,
} from './types';
import { buildSubmission, describeSaveFailure, isFormDirty, settingsToFormValues } from './utils';
import {
  stagedEditorCurrent,
  type StagedBusinessSettingsBinding,
} from './stagedBusinessSettingsWriter';

type Notice = { tone: 'error' | 'info' | 'success'; message: string };

type BusinessSettingsFormProps = {
  settings: BusinessSettings;
  workspaceId: string;
  /** The authorization visit this form belongs to; a refusal retires it. */
  visit: PrivateReadVisit;
  /** The visit's save gate: one-flight lock and unknown-outcome pause, shared across form remounts. */
  saveGate: SaveGate;
  /** Reports whether this mounted view and its visit are still current, so a late callback does nothing. */
  isCurrent: () => boolean;
  /** The proof a save needs; a save is offered and sent only while it is current. */
  access: SettingsEditAccess;
  /** Tells the screen the seller has edited something, so it asks for the proof. */
  onEditStart: () => void;
  /** Reloads the latest settings, with fresh proof, and restarts the form from them. 'noProof' means the access could not be confirmed. */
  onReload: () => Promise<'reloaded' | 'noProof' | 'notLoaded'>;
  stagedMode?: boolean;
  stagedBinding?: StagedBusinessSettingsBinding;
};

/** Names a country or currency code for the read-only fields; an unknown code is shown as it is. */
function describeCode(code: string, names: readonly { code: string; name: string }[]) {
  const match = names.find((entry) => entry.code === code);
  return match ? `${match.name} (${code})` : code;
}

/** Lists the plain facts about the profile; none of them is a tax or invoice verdict. */
function readinessMessages(settings: BusinessSettings): string[] {
  const { readiness } = settings;
  const messages: string[] = [];
  if (!readiness.orderCurrencySupported) messages.push(STRINGS.currencyUnsupported);
  messages.push(readiness.taxIdProvided ? STRINGS.taxIdSaved : STRINGS.taxIdMissing);
  messages.push(readiness.companyEmailProvided ? STRINGS.emailSaved : STRINGS.emailMissing);
  return messages;
}

/**
 * The editable business profile. It keeps the seller's draft on every failure, sends only changed
 * fields with the version it loaded, and on a stale version asks the seller to reload instead of
 * overwriting someone else's change.
 */
export function BusinessSettingsForm({
  settings: loadedSettings,
  workspaceId,
  visit,
  saveGate,
  isCurrent,
  access,
  onEditStart,
  onReload,
  stagedMode = false,
  stagedBinding,
}: BusinessSettingsFormProps) {
  // The settings this draft is based on. A background refresh must not move them, or a stale draft would pass the version check.
  const [settings, setSettings] = useState(loadedSettings);
  const [values, setValues] = useState<BusinessSettingsFormValues>(() =>
    settingsToFormValues(loadedSettings)
  );
  const [errors, setErrors] = useState<BusinessSettingsFieldErrors>({});
  const [notice, setNotice] = useState<Notice>();
  const [hasConflict, setHasConflict] = useState(false);
  const conflictRef = useRef(false);
  // This form instance's identity: false once it is replaced or closed, so its retained callbacks do nothing.
  const live = useRef(false);
  // True only between the moment a save's request may leave and the moment its outcome is handled.
  const isDispatching = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      // Closed after a request may have left: its answer will never reach a form, so the outcome is unknown until the settings are reloaded.
      if (saveGate.inFlight && isDispatching.current) saveGate.set({ unknown: true });
    };
  }, [saveGate]);
  // The gate is the synchronous one-flight lock and the unknown-outcome pause; rendered pending state lags a press, so it cannot stop a second dispatch. It is shared by every form of this visit.
  useSyncExternalStore(saveGate.subscribe, saveGate.getVersion);
  const isOutcomeUnknown = saveGate.unknown;
  const isSaving = saveGate.inFlight;
  /** Reports whether this form, its visit and the authenticated scope are all still current. */
  const isLive = () => live.current && isCurrent();
  // The draft generation and base version of the latest render. A callback kept from an older render carries older values and is refused.
  const [draftGeneration, setDraftGeneration] = useState(0);
  const latest = useRef({ generation: 0, version: loadedSettings.version });
  useLayoutEffect(() => {
    latest.current = { generation: draftGeneration, version: settings.version };
  });
  /** Moves the draft generation forward at once (not at the next render), so an older render's callbacks are stale immediately. */
  function advanceGeneration(version?: string) {
    const generation = latest.current.generation + 1;
    latest.current = { generation, version: version ?? latest.current.version };
    setDraftGeneration(generation);
  }
  const [isConfirmingDiscard, setIsConfirmingDiscard] = useState(false);
  const mutation = useUpdateBusinessSettings(workspaceId, visit);

  const isDirty = isFormDirty(settings, values);
  useUnsavedChangesGuard(isDirty);
  // The first edit asks the screen for the proof; viewing alone never does.
  useLayoutEffect(() => {
    if (isDirty) onEditStart();
  }, [isDirty, onEditStart]);
  const isEditUnsupported =
    access.state === 'unsupported' || (stagedMode && !stagedEditorCurrent(stagedBinding));
  const canEditStage = () => !stagedMode || stagedEditorCurrent(stagedBinding);

  /** Updates one field's text and clears its message, so an error does not outlive the edit that fixes it. */
  function changeField(field: keyof BusinessSettingsFormValues, text: string) {
    if (
      saveGate.inFlight ||
      isEditUnsupported ||
      !isLive() ||
      !canEditStage() ||
      (stagedMode && field === 'taxId')
    )
      return;
    advanceGeneration();
    setValues((current) => ({ ...current, [field]: text }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setNotice(undefined);
  }

  /** Validates the draft with the shared contract, then saves it once against a fresh proof; a failure leaves the draft untouched. */
  function save() {
    // A save is dispatched only by the latest render's callback (current draft and base version), for the identity and visit this form was opened under, once at a time, and never after an unknown outcome.
    const isLatestRender =
      latest.current.generation === draftGeneration && latest.current.version === settings.version;
    if (
      saveGate.inFlight ||
      saveGate.unknown ||
      (stagedMode && conflictRef.current) ||
      !isLatestRender ||
      !isLive() ||
      !canEditStage()
    )
      return;
    const submission = buildSubmission(settings, values);
    if (submission.status === 'unchanged') {
      setNotice({ tone: 'info', message: STRINGS.nothingToSave });
      return;
    }
    if (submission.status === 'invalid') {
      setErrors(submission.errors);
      setNotice({ tone: 'error', message: STRINGS.checkFields });
      return;
    }
    // Without a current proof nothing is sent; the draft stays as it is.
    if (access.state !== 'ready') {
      if (!isEditUnsupported) setNotice({ tone: 'error', message: STRINGS.notSentAccess });
      return;
    }
    setNotice(undefined);
    saveGate.set({ inFlight: true });
    const { generation, version } = latest.current;
    void dispatchSave(submission.request, generation, version);
  }

  /**
   * Gets a fresh proof for this member, then sends the reviewed draft once, with the version it was loaded at. Right
   * before the request leaves, the form, draft generation, base version, live scope and that exact proof must all
   * still be current; when the answer arrives the proof must still be current too, or nothing of the answer is shown
   * and saving stays paused until a fresh read.
   */
  async function dispatchSave(
    request: Parameters<typeof mutation.save>[0]['request'],
    generation: number,
    version: string
  ) {
    let proof: Awaited<ReturnType<typeof access.refresh>> = null;
    try {
      proof = await access.refresh().catch(() => null);
      // Nothing has been sent yet, so neither of these is a failure to show or an unknown outcome.
      if (!isLive() || !canEditStage()) return;
      if (!proof) {
        setNotice({ tone: 'error', message: STRINGS.notSentAccess });
        return;
      }
      if (
        saveGate.unknown ||
        latest.current.generation !== generation ||
        latest.current.version !== version
      ) {
        return;
      }
      isDispatching.current = true;
      const dispatchProof = proof;
      const saved = await mutation.save({
        request: { ...request, expectedMemberId: dispatchProof.memberId },
        staged:
          stagedMode && stagedBinding ? { binding: stagedBinding, base: settings } : undefined,
        // Checked again inside the mutation, right before the request leaves: the same form, draft generation, base version, live scope and proof.
        canDispatch: () =>
          isLive() &&
          canEditStage() &&
          !saveGate.unknown &&
          latest.current.generation === generation &&
          latest.current.version === version &&
          access.isCurrent(dispatchProof),
      });
      if (!isLive()) return;
      if (!canEditStage() || !access.isCurrent(proof)) {
        // The write was answered but its authorization is no longer current: show nothing from the answer and pause until the latest is read with a fresh proof.
        saveGate.set({ unknown: true });
        return;
      }
      advanceGeneration(saved.version);
      setSettings(saved);
      setValues(settingsToFormValues(saved));
      setNotice({ tone: 'success', message: STRINGS.saved });
    } catch (error: unknown) {
      // Nothing was sent, so this is neither a failure to show nor an unknown outcome.
      if (error instanceof StaleSaveError) return;
      if (isDispatching.current && (!canEditStage() || !access.isCurrent(proof))) {
        saveGate.set({ unknown: true });
        return;
      }
      const failure = describeSaveFailure(error);
      // Closed first, whether or not this form is still shown, and before the lock below opens.
      if (failure.kind === 'unknown') saveGate.set({ unknown: true });
      if (!isLive()) return;
      if (failure.kind === 'conflict') {
        conflictRef.current = true;
        setHasConflict(true);
      } else if (failure.kind !== 'unknown') {
        setErrors(failure.fieldErrors);
        setNotice({ tone: 'error', message: failure.message });
      }
    } finally {
      isDispatching.current = false;
      saveGate.set({ inFlight: false });
    }
  }

  /** Reloads only when no save is in flight, so a reload can never overlap a write it might not show; says so when access could not be confirmed. */
  async function reload() {
    if (saveGate.inFlight || !isLive() || (stagedMode && saveGate.unknown)) return;
    const outcome = await onReload();
    if (outcome === 'noProof' && isLive()) {
      setNotice({ tone: 'error', message: STRINGS.reloadNotConfirmed });
    }
  }

  /** Puts the saved values back and clears every message. */
  function discard() {
    if (saveGate.inFlight || !isLive() || latest.current.generation !== draftGeneration) return;
    advanceGeneration();
    setValues(settingsToFormValues(settings));
    setErrors({});
    setNotice(undefined);
    setIsConfirmingDiscard(false);
  }

  return (
    <View className="w-full max-w-2xl gap-6 self-center">
      <Text accessibilityRole="header" variant="title">
        {STRINGS.title}
      </Text>

      {hasConflict || isOutcomeUnknown ? (
        // The error banner is one accessible element, so the recovery button sits beside it, not inside it.
        <View className="gap-3">
          <Banner tone="error">
            <Text className="font-semibold">
              {isOutcomeUnknown ? STRINGS.unknownTitle : STRINGS.conflictTitle}
            </Text>
            <Text>
              {isOutcomeUnknown && stagedMode
                ? 'The staged save has an uncertain outcome. Further saves remain paused; a fresh profile read cannot confirm this operation.'
                : isOutcomeUnknown
                  ? STRINGS.unknownBody
                  : STRINGS.conflictBody}
            </Text>
          </Banner>
          <Button
            disabled={isSaving || (stagedMode && isOutcomeUnknown)}
            label={STRINGS.conflictAction}
            onPress={() => void reload()}
            variant="secondary"
          />
        </View>
      ) : null}
      {isEditUnsupported ? <Banner tone="info">{STRINGS.editUnavailableDevice}</Banner> : null}
      {isDirty && access.state === 'checking' ? (
        <Banner tone="info">{STRINGS.accessChecking}</Banner>
      ) : null}
      {isDirty && !isOutcomeUnknown && access.state === 'unconfirmed' ? (
        <View className="gap-3">
          <Banner tone="error">{STRINGS.accessUnconfirmed}</Banner>
          <Button
            disabled={isSaving}
            label={STRINGS.accessRecheck}
            onPress={() => void access.refresh().catch(() => null)}
            variant="secondary"
          />
        </View>
      ) : null}
      {notice ? <Banner tone={notice.tone}>{notice.message}</Banner> : null}

      <Card className="gap-4 p-4">
        {BUSINESS_SETTINGS_FIELDS.map((field) => (
          <FormField
            key={field.name}
            error={errors[field.name]}
            hint={field.hint}
            label={field.label}
            required={field.required}
          >
            <TextInput
              aria-required={field.required}
              autoCapitalize={field.autoCapitalize}
              autoComplete={field.autoComplete}
              className={field.multiline ? 'h-28' : undefined}
              editable={!isSaving && !isEditUnsupported && !(stagedMode && field.name === 'taxId')}
              invalid={Boolean(errors[field.name])}
              keyboardType={field.keyboardType}
              multiline={field.multiline}
              onChangeText={(text) => changeField(field.name, text)}
              textAlignVertical={field.multiline ? 'top' : undefined}
              value={values[field.name]}
              variant="form"
            />
          </FormField>
        ))}
      </Card>

      <Card className="gap-4 p-4">
        <View className="gap-1">
          <Text variant="label">{STRINGS.lockedTitle}</Text>
          <Text className="text-muted-foreground">{STRINGS.lockedBody}</Text>
        </View>
        <FormField label={STRINGS.country}>
          <TextInput
            editable={false}
            value={describeCode(settings.country, COUNTRIES)}
            variant="form"
          />
        </FormField>
        <FormField label={STRINGS.currency}>
          <TextInput
            editable={false}
            value={describeCode(settings.currency, CURRENCIES)}
            variant="form"
          />
        </FormField>
      </Card>

      <Card className="gap-2 p-4">
        <Text accessibilityRole="header" variant="label">
          {STRINGS.readinessTitle}
        </Text>
        {readinessMessages(settings).map((message) => (
          <Text key={message} className="text-muted-foreground">
            {message}
          </Text>
        ))}
      </Card>

      <View className="flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Button
          disabled={!isDirty || isSaving}
          label={STRINGS.discard}
          onPress={() => setIsConfirmingDiscard(true)}
          variant="secondary"
        />
        <Button
          disabled={
            !isDirty ||
            isOutcomeUnknown ||
            (stagedMode && hasConflict) ||
            isEditUnsupported ||
            access.state !== 'ready'
          }
          label={isSaving ? STRINGS.saving : STRINGS.save}
          loading={isSaving}
          onPress={save}
        />
      </View>

      <AlertDialog isOpen={isConfirmingDiscard} onClose={() => setIsConfirmingDiscard(false)}>
        <AlertDialogBackdrop accessibilityLabel={STRINGS.discardKeep} />
        <AlertDialogContent accessibilityLabel={STRINGS.discardTitle}>
          <AlertDialogHeader>
            <Text accessibilityRole="header" variant="title">
              {STRINGS.discardTitle}
            </Text>
          </AlertDialogHeader>
          <AlertDialogBody>
            <Text className="text-muted-foreground">{STRINGS.discardBody}</Text>
          </AlertDialogBody>
          <AlertDialogFooter className="flex-row flex-wrap justify-end gap-2">
            <Button
              label={STRINGS.discardKeep}
              onPress={() => setIsConfirmingDiscard(false)}
              variant="secondary"
            />
            <Button label={STRINGS.discardConfirm} onPress={discard} />
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </View>
  );
}
