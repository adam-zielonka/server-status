import { useTelemetrySource, TelemetrySource } from '@/hooks/use-telemetry-source'
import { DataCard, EmptyState, type DataCardProps } from '@/components/data-card'

export const TelemetrySourceProvider = TelemetrySource.Provider

// Every collector section shares the parent's source state. A failed or pending
// request must not be presented as a disabled or unconfigured integration.
export function TelemetryCard({ children, ...props }: DataCardProps) {
  const source = useTelemetrySource()
  const unavailable = !source.available
  return (
    <DataCard
      {...props}
      loading={props.loading || !!(unavailable && source.state === 'loading')}
      error={props.error || source.error}
      retry={props.retry || source.retry}
    >
      {unavailable && source.error ? null : children}
    </DataCard>
  )
}

// A module that was just turned on has nothing to show until the collector
// has run with it once.
export function AwaitingCollector() {
  return (
    <EmptyState
      title="Waiting for the next collector run"
      description="This was turned on a moment ago. Its first readings arrive with the next sample."
    />
  )
}
