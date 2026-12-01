import { zodResolver } from '@hookform/resolvers/zod';
import { ApiError } from '@repo/api-client';
import { createUserSchema, type CreateUserInput } from '@repo/contracts';
import { Button, Card, FormField, Screen, Text, TextInput } from '@repo/ui';
import { Controller, useForm } from 'react-hook-form';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useCreateUser } from '../hooks/useCreateUser';
import { useUsers } from '../hooks/useUsers';

export function AuthScreen() {
  const { theme } = useUnistyles();
  const createUser = useCreateUser();
  const users = useUsers();
  const {
    control,
    formState: { errors },
    handleSubmit,
    reset,
    setError,
  } = useForm<CreateUserInput>({
    defaultValues: { email: '', name: '' },
    resolver: zodResolver(createUserSchema),
  });

  const submit = handleSubmit(async (values) => {
    if (createUser.isPending) {
      return;
    }

    try {
      await createUser.mutateAsync(values);
      reset();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'email_taken') {
        setError('email', { message: error.message });
      }
    }
  });

  const submitError =
    createUser.error &&
    !(createUser.error instanceof ApiError && createUser.error.code === 'email_taken')
      ? 'Could not save. Please try again.'
      : undefined;

  return (
    <Screen>
      <View style={{ gap: theme.space.sm }}>
        <Text selectable variant="title">
          Add a user
        </Text>
        <Text selectable style={{ color: theme.colors.mutedText }}>
          Saved straight to the database for now.
        </Text>
      </View>

      <FormField error={errors.name?.message} label="Name">
        <Controller
          control={control}
          name="name"
          render={({ field }) => (
            <TextInput
              accessibilityLabel="Name"
              autoCapitalize="words"
              autoComplete="name"
              invalid={Boolean(errors.name)}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              placeholder="Asha Rao"
              value={field.value}
            />
          )}
        />
      </FormField>

      <FormField error={errors.email?.message} label="Email">
        <Controller
          control={control}
          name="email"
          render={({ field }) => (
            <TextInput
              accessibilityLabel="Email"
              autoCapitalize="none"
              autoComplete="email"
              autoCorrect={false}
              inputMode="email"
              invalid={Boolean(errors.email)}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              onSubmitEditing={submit}
              placeholder="asha@example.com"
              returnKeyType="done"
              value={field.value}
            />
          )}
        />
      </FormField>

      {submitError ? (
        <Text accessibilityRole="alert" selectable style={{ color: theme.colors.danger }}>
          {submitError}
        </Text>
      ) : null}
      {createUser.isSuccess ? (
        <Text accessibilityRole="alert" selectable style={{ color: theme.colors.success }}>
          Saved.
        </Text>
      ) : null}

      <Button label="Save" loading={createUser.isPending} onPress={submit} />

      <View style={{ gap: theme.space.sm }}>
        <Text variant="title">Saved users</Text>
        {users.isPending ? <Text>Loading…</Text> : null}
        {users.isError ? (
          <View style={{ gap: theme.space.sm }}>
            <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>
              Could not load users.
            </Text>
            <Button label="Retry" onPress={() => users.refetch()} variant="secondary" />
          </View>
        ) : null}
        {users.isSuccess && users.data.length === 0 ? (
          <Text style={{ color: theme.colors.mutedText }}>No users yet.</Text>
        ) : null}
        {users.data?.map((user) => (
          <Card key={user.id}>
            <Text variant="label">{user.name}</Text>
            <Text selectable style={{ color: theme.colors.mutedText }}>
              {user.email}
            </Text>
          </Card>
        ))}
      </View>
    </Screen>
  );
}
