import { useEffect, useState } from 'react'
import { Circle, CircleMarker, MapContainer, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'

type Props = {
  lat: number | null
  lng: number | null
  radius: number
  fallback: [number, number]
  onPick: (lat: number, lng: number, address?: string) => void
}

type SearchHit = { display_name: string; lat: string; lon: string }

function ClickToPick({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onPick(e.latlng.lat, e.latlng.lng) })
  return null
}

function FollowPin({ lat, lng }: { lat: number | null; lng: number | null }) {
  const map = useMap()
  useEffect(() => {
    if (lat != null && lng != null && !map.getBounds().contains([lat, lng])) {
      map.setView([lat, lng], Math.max(map.getZoom(), 16))
    }
  }, [lat, lng, map])
  return null
}

export default function LocationPicker({ lat, lng, radius, fallback, onPick }: Props) {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const hasPin = lat != null && lng != null
  const center: [number, number] = hasPin ? [lat, lng] : fallback

  async function search() {
    if (!query.trim()) return
    setSearching(true)
    setSearchError(null)
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(query)}`
      const res = await fetch(url, { headers: { 'Accept-Language': 'en' } })
      const data = (await res.json()) as SearchHit[]
      setHits(data)
      if (data.length === 0) setSearchError('No places found. Try another name, or click the map.')
    } catch {
      setSearchError('Search failed. Click the map to place the pin instead.')
    }
    setSearching(false)
  }

  function useMyLocation() {
    navigator.geolocation?.getCurrentPosition(
      (pos) => onPick(pos.coords.latitude, pos.coords.longitude),
      () => setSearchError("Couldn't get your location."),
      { enableHighAccuracy: true, timeout: 10000 },
    )
  }

  return (
    <div className="location-picker">
      <div className="search-row">
        <input
          placeholder="Search for a place or address"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              search()
            }
          }}
        />
        <button type="button" className="btn small secondary" onClick={search} disabled={searching}>
          {searching ? 'Searching…' : 'Search'}
        </button>
        <button type="button" className="btn small secondary" onClick={useMyLocation}>
          Use my location
        </button>
      </div>
      {searchError && <p className="error small">{searchError}</p>}
      {hits.length > 0 && (
        <ul className="search-hits">
          {hits.map((h) => (
            <li key={`${h.lat},${h.lon}`}>
              <button
                type="button"
                onClick={() => {
                  onPick(parseFloat(h.lat), parseFloat(h.lon), h.display_name)
                  setHits([])
                }}
              >
                {h.display_name}
              </button>
            </li>
          ))}
        </ul>
      )}

      <MapContainer center={center} zoom={hasPin ? 16 : 13} className="map" scrollWheelZoom>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <ClickToPick onPick={(a, b) => onPick(a, b)} />
        <FollowPin lat={lat} lng={lng} />
        {hasPin && (
          <>
            <Circle center={[lat, lng]} radius={radius} pathOptions={{ color: '#e63946', weight: 1, fillOpacity: 0.12 }} />
            <CircleMarker center={[lat, lng]} radius={7} pathOptions={{ color: '#14213d', fillColor: '#e63946', fillOpacity: 1, weight: 2 }} />
          </>
        )}
      </MapContainer>
      <p className="muted small">
        {hasPin
          ? `Pin at ${lat.toFixed(5)}, ${lng.toFixed(5)}. Click the map to move it. The red circle is the check-in area.`
          : 'Click the map to place the check-in pin.'}
      </p>
    </div>
  )
}
