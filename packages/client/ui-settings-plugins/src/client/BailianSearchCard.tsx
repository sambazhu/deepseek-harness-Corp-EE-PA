/**
 * The Bailian web-search provider's card: its endpoint, its model, its
 * generated-token budget, and the key — which is written through the
 * credentials domain, never into the settings section, so the literal never
 * rides a response.
 */

import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { SecretField, ValueField } from './fields.tsx'
import { PluginCard } from './PluginCard.tsx'
import type { BailianSearchCardFace } from './bailian-search-card-controller.ts'
import type {} from './slot-contract.ts'

/** Props the renderer binds for the Bailian search card. */
export type BailianSearchCardProps =
  PropsRuntime<'settings.plugin.item'>
  & PropsLocale<'settings.plugins'>
  & InjectFace<BailianSearchCardFace>

/**
 * Render the Bailian search card.
 * @param props - locale copy, the card snapshot, and its form actions.
 * @returns the card.
 */
export function BailianSearchCard(props: BailianSearchCardProps) {
  const { t } = props
  const state = props.useBailianSearchCard(snapshot => snapshot)
  const disabled = !state.writable
  return (
    <PluginCard
      t={t}
      titleKey="bailianSearchTitle"
      descriptionKey="bailianSearchDescription"
      state={state}
      onSave={props.save}
      onDiscard={props.discard}
    >
      <SecretField
        id="plugin-config-bailian-search-key"
        label={t('bailianSearchApiKey')}
        hint={t('bailianSearchApiKeyHint')}
        // The credentials domain accepts a key even when the settings document
        // itself is read-only; they are separate stores with separate refusals.
        // Its own writability is what disables this control — a key sourced
        // from the process environment cannot be written from here.
        disabled={!state.apiKeyWritable}
        text={state.apiKey.text}
        configured={state.apiKeyConfigured}
        stateLabel={state.apiKeyConfigured ? t('bailianSearchApiKeySet') : t('bailianSearchApiKeyUnset')}
        onEdit={(text) => { props.edit('apiKey', text) }}
      />
      <ValueField
        id="plugin-config-bailian-search-endpoint"
        label={t('bailianSearchBaseUrl')}
        hint={t('bailianSearchBaseUrlHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        disabled={disabled}
        {...state.baseURL}
        onEdit={(text) => { props.edit('baseURL', text) }}
        onReset={() => { props.resetField('baseURL') }}
      />
      <ValueField
        id="plugin-config-bailian-search-model"
        label={t('bailianSearchModel')}
        hint={t('bailianSearchModelHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        disabled={disabled}
        {...state.model}
        onEdit={(text) => { props.edit('model', text) }}
        onReset={() => { props.resetField('model') }}
      />
      <ValueField
        id="plugin-config-bailian-search-max-output-tokens"
        label={t('bailianSearchMaxOutputTokens')}
        hint={t('bailianSearchMaxOutputTokensHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={disabled}
        {...state.maxOutputTokens}
        onEdit={(text) => { props.edit('maxOutputTokens', text) }}
        onReset={() => { props.resetField('maxOutputTokens') }}
      />
      <ValueField
        id="plugin-config-bailian-search-strategy"
        label={t('bailianSearchStrategy')}
        hint={t('bailianSearchStrategyHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        disabled={disabled}
        {...state.searchStrategy}
        onEdit={(text) => { props.edit('searchStrategy', text) }}
        onReset={() => { props.resetField('searchStrategy') }}
      />
    </PluginCard>
  )
}
