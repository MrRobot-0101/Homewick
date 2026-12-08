import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Pet, PetInput, PetSex, PetSpecies } from '@hearth/shared';
import { Button, Checkbox, ColorPicker, EmojiPicker, Field, Modal, SegmentedControl, Select, Switch, TextArea, TextInput, confirmDialog, toast } from '../../ui';
import { useMembers } from '../../lib/hooks';
import { petsApi, usePetsAction } from './api';
import { PET_EMOJI, SPECIES, todayIso } from './format';

const DEFAULT_COLOR = '#C2912B';

/** Add or edit a pet. Only the name is needed; everything else can wait. */
/** `stay`: after adding, stay where we are (the setup guide) instead of opening the new pet. */
export function PetEditor({ pet, onClose, stay }: { pet?: Pet; onClose: () => void; stay?: boolean }) {
  const navigate = useNavigate();
  const act = usePetsAction();
  const [name, setName] = useState(pet?.name ?? '');
  const [species, setSpecies] = useState<PetSpecies>(pet?.species ?? 'dog');
  const [emoji, setEmoji] = useState(pet?.emoji ?? '🐶');
  const [emojiChosen, setEmojiChosen] = useState(Boolean(pet));
  const [color, setColor] = useState(pet?.color ?? DEFAULT_COLOR);
  const [breed, setBreed] = useState(pet?.breed ?? '');
  const [dateOfBirth, setDateOfBirth] = useState(pet?.dateOfBirth ?? '');
  const [sex, setSex] = useState<PetSex>(pet?.sex ?? 'unknown');
  const [neutered, setNeutered] = useState<'yes' | 'no' | 'unknown'>(pet?.neutered === true ? 'yes' : pet?.neutered === false ? 'no' : 'unknown');
  const [markings, setMarkings] = useState(pet?.markings ?? '');
  const [microchip, setMicrochip] = useState(pet?.microchip ?? '');
  const [vetName, setVetName] = useState(pet?.vet.name ?? '');
  const [vetPhone, setVetPhone] = useState(pet?.vet.phone ?? '');
  const [vetAddress, setVetAddress] = useState(pet?.vet.address ?? '');
  const [notes, setNotes] = useState(pet?.notes ?? '');
  const [walks, setWalks] = useState(pet?.walks ?? true);
  const [walksChosen, setWalksChosen] = useState(Boolean(pet));
  const [can, setCan] = useState(pet?.childrenCan ?? { feed: true, walk: true, medicate: false, medicateIds: [] });
  const children = useMembers().filter((m) => m.role === 'child');
  const [more, setMore] = useState(Boolean(pet));
  const [tried, setTried] = useState(false);

  const pickSpecies = (s: PetSpecies) => {
    setSpecies(s);
    if (!emojiChosen) setEmoji(SPECIES.find((x) => x.value === s)?.emoji ?? '🐾');
    if (!walksChosen) setWalks(s === 'dog');
  };

  const nameError = name.trim() ? null : 'Give your pet a name';
  const dobError = dateOfBirth && dateOfBirth > todayIso() ? 'That date has not happened yet' : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (nameError || dobError) return;
    const input: PetInput = {
      name: name.trim(),
      species,
      emoji,
      color,
      breed: breed.trim(),
      dateOfBirth: dateOfBirth || null,
      sex,
      neutered: neutered === 'unknown' ? null : neutered === 'yes',
      markings: markings.trim(),
      microchip: microchip.trim(),
      vet: { name: vetName.trim(), phone: vetPhone.trim(), address: vetAddress.trim() },
      notes: notes.trim(),
      walks,
      childrenCan: can,
    };
    if (pet) {
      act.mutate(() => petsApi.updatePet(pet.id, input), { onSuccess: () => (toast('Saved', 'success'), onClose()) });
    } else {
      act.mutate(() => petsApi.createPet(input), {
        onSuccess: (created) => {
          toast(`${created.name} is part of the family`, 'success');
          onClose();
          if (!stay) navigate(`/pets/${created.id}`);
        },
      });
    }
  };

  const archive = () => {
    if (!pet) return;
    act.mutate(() => petsApi.updatePet(pet.id, { archived: !pet.archived }), {
      onSuccess: () => (toast(pet.archived ? `${pet.name} is back on the list` : `${pet.name} has been moved to "No longer with us"`), onClose()),
    });
  };
  const remove = async () => {
    if (!pet) return;
    const ok = await confirmDialog({
      title: `Delete ${pet.name}?`,
      body: 'This removes everything kept here about them — feeding, medicine, vet visits, records and weights. If they are no longer with you, moving them to "No longer with us" keeps the memories.',
      confirmLabel: 'Delete everything',
      danger: true,
    });
    if (!ok) return;
    act.mutate(() => petsApi.deletePet(pet.id), {
      onSuccess: () => {
        toast('Deleted');
        onClose();
        navigate('/pets', { replace: true });
      },
    });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={pet ? `Edit ${pet.name}` : 'Add a pet'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="pets-pet-form" loading={act.isPending}>
            {pet ? 'Save' : 'Add pet'}
          </Button>
        </>
      }
    >
      <form id="pets-pet-form" className="pets-form" onSubmit={submit} noValidate>
        <Field label="Name" error={tried ? nameError : undefined}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Biscuit" maxLength={60} autoFocus={!pet} />
        </Field>
        <Field label="What kind of animal?">
          <Select value={species} onChange={(e) => pickSpecies(e.target.value as PetSpecies)}>
            {SPECIES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>
        <div className="pets-fieldset">
          <span className="h-field__label">Picture</span>
          <EmojiPicker
            value={emoji}
            options={PET_EMOJI}
            onChange={(v) => {
              setEmoji(v);
              setEmojiChosen(true);
            }}
          />
        </div>
        <div className="pets-fieldset">
          <span className="h-field__label">Colour</span>
          <ColorPicker value={color} onChange={setColor} />
        </div>

        {!more ? (
          <Button variant="ghost" onClick={() => setMore(true)}>
            Add more details (breed, birthday, vet…)
          </Button>
        ) : (
          <>
            <div className="pets-form__row">
              <Field label="Breed">
                <TextInput value={breed} onChange={(e) => setBreed(e.target.value)} placeholder="Cockapoo" maxLength={80} />
              </Field>
              <Field label="Date of birth" hint="A rough date is fine" error={tried ? dobError : undefined}>
                <TextInput type="date" value={dateOfBirth} max={todayIso()} onChange={(e) => setDateOfBirth(e.target.value)} />
              </Field>
            </div>
            <div className="pets-fieldset">
              <span className="h-field__label">Sex</span>
              <SegmentedControl
                size="sm"
                value={sex}
                onChange={setSex}
                options={[
                  { value: 'female', label: 'Female' },
                  { value: 'male', label: 'Male' },
                  { value: 'unknown', label: 'Not sure' },
                ]}
              />
            </div>
            <div className="pets-fieldset">
              <span className="h-field__label">Neutered or spayed?</span>
              <SegmentedControl
                size="sm"
                value={neutered}
                onChange={setNeutered}
                options={[
                  { value: 'yes', label: 'Yes' },
                  { value: 'no', label: 'No' },
                  { value: 'unknown', label: 'Not sure' },
                ]}
              />
            </div>
            <Field label="Colour and markings">
              <TextInput value={markings} onChange={(e) => setMarkings(e.target.value)} placeholder="Golden, white patch on chest" maxLength={200} />
            </Field>
            <Field label="Microchip number">
              <TextInput value={microchip} onChange={(e) => setMicrochip(e.target.value)} inputMode="numeric" maxLength={40} />
            </Field>

            <h3 className="pets-form__head">Vet</h3>
            <Field label="Practice">
              <TextInput value={vetName} onChange={(e) => setVetName(e.target.value)} placeholder="e.g. the practice name" maxLength={120} />
            </Field>
            <div className="pets-form__row">
              <Field label="Phone">
                <TextInput type="tel" value={vetPhone} onChange={(e) => setVetPhone(e.target.value)} maxLength={40} />
              </Field>
              <Field label="Address">
                <TextInput value={vetAddress} onChange={(e) => setVetAddress(e.target.value)} maxLength={300} />
              </Field>
            </div>

            <Field label="Notes" hint="Likes, dislikes, allergies, where the lead lives">
              <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={4000} />
            </Field>

            <h3 className="pets-form__head">Walks and helpers</h3>
            <Switch
              checked={walks}
              onChange={(v) => {
                setWalks(v);
                setWalksChosen(true);
              }}
              label="Walking rota"
              description="Plan who walks them and tick walks off"
            />
            <Switch checked={can.feed} onChange={(v) => setCan({ ...can, feed: v })} label="Children can mark meals as fed" description="Also lets the wall display do it" />
            {walks && <Switch checked={can.walk} onChange={(v) => setCan({ ...can, walk: v })} label="Children can mark walks as done" description="Also lets the wall display do it" />}
            <Switch
              checked={can.medicate}
              onChange={(v) => setCan({ ...can, medicate: v, medicateIds: v ? (can.medicateIds.length ? can.medicateIds : children.map((c) => c.id)) : [] })}
              label="Children can mark medicine as given"
              description="Off unless you switch it on. The vet's limits still apply to everyone."
            />
            {can.medicate &&
              (children.length === 0 ? (
                <p className="pets-hint">There are no children in the family yet. Add one in Settings, then choose them here.</p>
              ) : (
                <div className="pets-fieldset" role="group" aria-label="Which children can give medicine">
                  <span className="h-field__label">Which children</span>
                  {children.map((c) => (
                    <Checkbox
                      key={c.id}
                      checked={can.medicateIds.includes(c.id)}
                      color={c.color}
                      label={c.name}
                      onChange={(on) => setCan({ ...can, medicateIds: on ? [...can.medicateIds, c.id] : can.medicateIds.filter((id) => id !== c.id) })}
                    />
                  ))}
                </div>
              ))}

            {pet && (
              <div className="pets-form__danger">
                <Button variant="ghost" onClick={archive}>
                  {pet.archived ? 'Bring back to the list' : 'No longer with us'}
                </Button>
                <Button variant="ghost" onClick={remove}>
                  Delete…
                </Button>
              </div>
            )}
          </>
        )}
      </form>
    </Modal>
  );
}
