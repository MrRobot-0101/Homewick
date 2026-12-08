import { Navigate, Route, Routes } from 'react-router-dom';
import { AlbumPage } from './AlbumPage';
import { AlbumsPage } from './AlbumsPage';
import './photos.css';

/**
 * Photos — family albums.
 *   /photos                       albums grid, memories, share-sheet intake (?shared=1)
 *   /photos/:albumId              one album
 *   /photos/:albumId/p/:photoId   the same album with the photo viewer open (back closes it)
 */
export default function PhotosFeature() {
  return (
    <Routes>
      <Route index element={<AlbumsPage />} />
      {/* One route for the album and its viewer, so opening a photo never remounts the grid underneath. */}
      <Route path=":albumId/*" element={<AlbumPage />} />
      <Route path="*" element={<Navigate to="/photos" replace />} />
    </Routes>
  );
}
